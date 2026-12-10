import json
import logging
import time

import pytest
import torch
from fastapi.testclient import TestClient

import main
import mongo_planner
from local_inference import InferenceTimeout, generation_lock

TRACE = 'c88e05da-e789-4018-a7b0-9ca870700349'
PLAN = {'collection': 'orders', 'operation': 'count', 'filters': []}
BODY = {'question': 'Private user question', 'collections': [{'name': 'orders', 'fields': []}]}
HEADERS = {'x-service-key': 'test-service-key', 'X-Trace-Id': TRACE}


class Batch(dict):
    def to(self, device):
        return self


class Tokenizer:
    pad_token_id = 0
    eos_token_id = 2

    def __init__(self, raw):
        self.raw = raw

    def apply_chat_template(self, *args, **kwargs):
        return 'Private prompt and metadata'

    def __call__(self, *args, **kwargs):
        return Batch(input_ids=torch.tensor([[1, 2]]))

    def decode(self, *args, **kwargs):
        return self.raw


class Model:
    device = 'cpu'

    def generate(self, **kwargs):
        time.sleep(0.002)
        return torch.tensor([[1, 2, 3]])


def install_fakes(monkeypatch, raw=None, model=None):
    monkeypatch.setattr(mongo_planner, 'load_model', lambda: (Tokenizer(raw if raw is not None else json.dumps(PLAN)), model or Model()))


def timing(response):
    return json.loads(response.headers['X-Mongo-Planner-Timing'])


def test_real_planner_measures_generation_separately_and_correlates_trace_without_content(monkeypatch, caplog):
    install_fakes(monkeypatch)
    with caplog.at_level(logging.INFO, logger='uvicorn.error'):
        response = TestClient(main.app).post('/mongo/plan', json=BODY, headers=HEADERS)
    assert response.status_code == 200
    assert response.json()['plan']['collection'] == 'orders'
    measured = timing(response)
    assert set(measured) == {'model_slot_ms', 'model_load_wait_ms', 'prompt_prepare_ms', 'generation_ms', 'plan_parse_ms', 'total_ms'}
    assert measured['generation_ms'] > 0
    assert measured['total_ms'] >= measured['generation_ms']
    records = [json.loads(r.message) for r in caplog.records if 'mongo_model_timing' in r.message]
    assert len(records) == 1
    assert records[0]['trace_id'] == TRACE
    assert records[0]['outcome'] == 'planned'
    assert 'Private' not in json.dumps(records)
    assert 'test-service-key' not in json.dumps(records)


def test_busy_rejects_immediately_without_loading_or_generation(monkeypatch):
    def forbidden():
        pytest.fail('Busy requests must not load the model')
    monkeypatch.setattr(mongo_planner, 'load_model', forbidden)
    with generation_lock:
        response = TestClient(main.app).post('/mongo/plan', json=BODY, headers=HEADERS)
    assert response.status_code == 503
    assert response.json()['detail'] == 'The AI model is busy.'
    assert set(timing(response)) == {'model_slot_ms', 'total_ms'}


def test_timeout_still_returns_measured_generation_without_running_later_stages(monkeypatch):
    class SlowModel(Model):
        def generate(self, **kwargs):
            raise InferenceTimeout('private generation details')
    install_fakes(monkeypatch, model=SlowModel())
    response = TestClient(main.app).post('/mongo/plan', json=BODY, headers=HEADERS)
    assert response.status_code == 504
    assert 'generation_ms' in timing(response)
    assert 'plan_parse_ms' not in timing(response)
    assert 'private' not in response.text
    assert not generation_lock.locked()


@pytest.mark.parametrize('raw', ['null', 'private invalid model output'])
def test_no_plan_and_invalid_output_keep_existing_api_shape_and_safe_measurements(monkeypatch, raw):
    install_fakes(monkeypatch, raw=raw)
    response = TestClient(main.app).post('/mongo/plan', json=BODY, headers=HEADERS)
    assert response.status_code == 200
    assert response.json() == {'plan': None}
    assert 'generation_ms' in timing(response)
    assert 'plan_parse_ms' in timing(response)
    assert 'private' not in response.text


def test_model_load_failure_has_no_invented_generation_time(monkeypatch):
    def failing_load():
        raise RuntimeError('private checkpoint path')
    monkeypatch.setattr(mongo_planner, 'load_model', failing_load)
    response = TestClient(main.app).post('/mongo/plan', json=BODY, headers=HEADERS)
    assert response.status_code == 500
    assert 'model_load_wait_ms' in timing(response)
    assert 'generation_ms' not in timing(response)
    assert 'private' not in response.text
