from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
import main


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setitem(main._preload, 'thread', None)
    monkeypatch.setattr(main, 'start_model_loading', Mock())
    monkeypatch.setattr(main.model_loader, 'get_status', lambda: {'model_loaded': False, 'device': 'cpu', 'error': None})
    return TestClient(main.app)


def test_readiness_requires_service_auth(client):
    assert client.get('/ready').status_code == 401
    main.start_model_loading.assert_not_called()


@pytest.mark.parametrize('loaded,error,state,code', [(True, None, 'ready', 200), (False, None, 'loading', 503), (False, 'private/path', 'error', 503)])
def test_readiness_states(client, monkeypatch, loaded, error, state, code):
    monkeypatch.setattr(main.model_loader, 'get_status', lambda: {'model_loaded': loaded, 'device': 'cpu', 'error': error})
    response = client.get('/ready', headers={'x-service-key': 'test-service-key'})
    assert response.status_code == code
    assert response.json() == {'state': state, 'model_loaded': loaded, 'device': 'cpu'}
    assert 'private/path' not in response.text
    main.start_model_loading.assert_called_once()


@pytest.mark.parametrize('error,loading,code', [(None, True, 'MODEL_LOADING'), ('private path', False, 'MODEL_ERROR')])
def test_pipeline_does_not_wait_for_active_or_failed_loading(client, monkeypatch, error, loading, code):
    monkeypatch.setattr(main.model_loader, 'get_status', lambda: {'model_loaded': False, 'device': 'cpu', 'error': error})
    monkeypatch.setitem(main._preload, 'thread', Mock(is_alive=lambda: loading))
    pipeline = AsyncMock()
    monkeypatch.setattr(main, 'run_pipeline', pipeline)
    response = client.post('/pipeline/run', headers={'x-service-key': 'test-service-key'}, json={'user_prompt': 'customers', 'schema_json': {}})
    assert response.status_code == 503
    assert response.json()['detail']['code'] == code
    pipeline.assert_not_awaited()


def test_background_warmup_is_deduplicated(monkeypatch):
    monkeypatch.setitem(main._preload, 'thread', None)
    monkeypatch.setattr(main.model_loader, 'get_status', lambda: {'model_loaded': False, 'error': None})
    thread = Mock(is_alive=lambda: True)
    factory = Mock(return_value=thread)
    monkeypatch.setattr(main.threading, 'Thread', factory)
    main.start_model_loading()
    main.start_model_loading()
    factory.assert_called_once()
    thread.start.assert_called_once()
