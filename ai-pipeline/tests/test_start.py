"""Startup conflict checks do not import the app or load another model."""
import io
import json
import socket
import sys
from contextlib import contextmanager
from types import SimpleNamespace

import pytest

import start


@contextmanager
def occupied_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        yield listener.getsockname()[1]


@pytest.mark.parametrize('health,exit_code,message', [
    ({'status': 'ok', 'model_loaded': True}, 0, 'model ready'),
    ({'status': 'ok', 'model_loading': True}, 0, 'model loading'),
    ({'status': 'ok', 'model_loaded': False}, 0, 'waiting for first request'),
    ({'status': 'ok', 'model_error': 'private model path'}, 1, 'model loading failed'),
    (None, 1, 'could not verify'),
])
def test_occupied_port_never_starts_or_stops_a_server(monkeypatch, capsys, health, exit_code, message):
    monkeypatch.setattr(start, 'load_dotenv', lambda: None)
    monkeypatch.setattr(start, 'existing_pipeline', lambda *_: health)
    # Any attempt to create a new server would raise AttributeError.
    monkeypatch.setitem(sys.modules, 'uvicorn', SimpleNamespace())
    with occupied_port() as port:
        assert start.main(['--host', '127.0.0.1', '--port', str(port)]) == exit_code
    output = capsys.readouterr().out
    assert message in output
    assert 'private model path' not in output


def test_reserves_the_port_before_uvicorn_starts_and_releases_it_afterward(monkeypatch):
    monkeypatch.setattr(start, 'load_dotenv', lambda: None)
    bound = []

    class Server:
        started = True

        def __init__(self, config):
            assert config[0] == 'main:app'

        def run(self, sockets):
            bound.append(sockets[0].getsockname())
            with socket.socket() as competing:
                with pytest.raises(OSError):
                    competing.bind(bound[0])

    monkeypatch.setitem(sys.modules, 'uvicorn', SimpleNamespace(Config=lambda *a, **kw: a, Server=Server))
    assert start.main(['--host', '127.0.0.1', '--port', '0']) == 0
    with socket.socket() as released:
        released.bind(bound[0])


@pytest.mark.parametrize('api,health,expected', [
    ({'info': {'title': 'Another app'}, 'paths': {}}, {'status': 'ok'}, None),
    ({'info': {'title': 'DataSphere AI Pipeline'}, 'paths': {}}, {'status': 'ok'}, None),
    ({'info': {'title': 'DataSphere AI Pipeline'}, 'paths': dict.fromkeys(
        ['/health', '/ready', '/pipeline/run', '/mongo/plan', '/recommendations'], {})},
     {'status': 'ok', 'model_loaded': True}, {'status': 'ok', 'model_loaded': True}),
])
def test_detects_the_expected_api_before_reusing_a_listener(monkeypatch, api, health, expected):
    opener = SimpleNamespace(open=lambda url, **kw: io.BytesIO(json.dumps(api if url.endswith('openapi.json') else health).encode()))
    monkeypatch.setattr(start, 'build_opener', lambda *_: opener)
    assert start.existing_pipeline('127.0.0.1', 8000) == expected
