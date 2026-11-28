import asyncio
import threading
import time

import pytest
import torch

import graph
import nl2sql_service
from agents import generator_agent
from local_inference import (InferenceControl, InferenceTimeout, InferenceBusy, DeadlineCriteria,
                             inference_control, generation_lock, generation_slot, budget_seconds)
from .hybrid_fixtures import SIMPLE, SIMPLE_SQL, SCHEMA
from .test_nl2sql_service import FakeTokenizer, FakeModel
from .test_simple_aggregate import interpretation


def test_deadline_and_cancellation_stop_criterion():
    control = InferenceControl(10)
    criterion = DeadlineCriteria(control)
    assert not criterion(torch.zeros(1, 2), None)
    control.deadline = time.monotonic() - 1
    assert criterion(torch.zeros(1, 2), None)
    with pytest.raises(InferenceTimeout):
        control.check()
    parent = InferenceControl(10)
    child = InferenceControl(20, parent)
    assert child.deadline <= parent.deadline
    parent.cancelled.set()
    assert child.expired()


def test_busy_model_never_queues_or_loads_weights(monkeypatch):
    called = []
    monkeypatch.setattr(nl2sql_service, 'load_model', lambda: called.append(True))
    assert generation_lock.acquire(blocking=False)
    try:
        with pytest.raises(InferenceBusy):
            nl2sql_service.generate_sql(SIMPLE, SCHEMA)
    finally:
        generation_lock.release()
    assert not called


def test_worker_timeout_signals_cancellation_and_releases_lock(monkeypatch):
    finished = threading.Event()
    def slow(*args):
        try:
            with generation_slot() as control:
                while not control.expired():
                    finished.wait(.002)
                control.check()
        finally:
            finished.set()
    monkeypatch.setattr(generator_agent, 'generate_sql', slow)
    parent = InferenceControl(.03)
    async def run():
        token = inference_control.set(parent)
        try:
            with pytest.raises(InferenceTimeout):
                await generator_agent.run_generator_agent(SIMPLE, SCHEMA)
        finally:
            inference_control.reset(token)
    asyncio.run(run())
    assert parent.cancelled.is_set() and finished.is_set()
    assert not generation_lock.locked()


def test_cancelling_request_signals_worker_and_does_not_queue_next_call(monkeypatch):
    finished = threading.Event()
    entered = threading.Event()
    def slow(*args):
        try:
            with generation_slot() as control:
                entered.set()
                control.cancelled.wait(2)
                control.check()
        finally:
            finished.set()
    monkeypatch.setattr(generator_agent, 'generate_sql', slow)
    async def run():
        task = asyncio.create_task(generator_agent.run_generator_agent(SIMPLE, SCHEMA))
        while not entered.is_set():
            await asyncio.sleep(.002)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    asyncio.run(run())
    assert finished.is_set() and not generation_lock.locked()


def test_timeout_output_is_never_decoded_as_valid_sql(monkeypatch):
    tokenizer = FakeTokenizer('SELECT 1')
    model = FakeModel()
    control = InferenceControl(10)
    original = model.generate
    def generate(**kwargs):
        result = original(**kwargs)
        control.cancelled.set()
        return result
    monkeypatch.setattr(model, 'generate', generate)
    monkeypatch.setattr(nl2sql_service, 'load_model', lambda: (tokenizer, model))
    token = inference_control.set(control)
    try:
        with pytest.raises(InferenceTimeout):
            nl2sql_service.generate_sql(SIMPLE, SCHEMA)
    finally:
        inference_control.reset(token)
    assert tokenizer.decoded == [] and not generation_lock.locked()


def test_pipeline_total_timeout_is_explicit_and_cancels_control(monkeypatch):
    controls = []
    async def slow(state):
        controls.append(inference_control.get())
        await asyncio.sleep(2)
    monkeypatch.setattr(graph.pipeline, 'ainvoke', slow)
    monkeypatch.setattr(graph, 'budget_seconds', lambda *args: .02)
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'ERROR' and out['error_code'] == 'AI_GENERATION_TIMEOUT'
    assert controls[0].cancelled.is_set() and inference_control.get() is None
    assert out['sql_query'] is None and not out['attempts']


@pytest.mark.parametrize('error,code', [
    (InferenceTimeout('deadline'), 'AI_GENERATION_TIMEOUT'), (InferenceBusy('busy'), 'AI_MODEL_BUSY')])
def test_graph_distinguishes_busy_and_timeout_without_retrying(monkeypatch, error, code):
    monkeypatch.setenv('HYBRID_INTENT', 'on')
    calls = []
    async def generate(*args):
        calls.append(True)
        raise error
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generate)
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'ERROR' and out['error_code'] == code
    assert len(calls) == 1 and not out['attempts']


def test_simple_guidance_is_shorter_and_preserves_query_requirements():
    ir = interpretation()
    full = nl2sql_service.interpretation_guidance({'interpretation': ir})
    compact = nl2sql_service.interpretation_guidance({'interpretation': ir, 'interpretation_source': 'rules'})
    assert len(compact) < len(full) / 2
    for requirement in ('AVG(grades.marks)', 'courses.course_name', 'DESC', 'Limit: 5', 'include it in SELECT'):
        assert requirement in compact


@pytest.mark.parametrize('value,expected', [('invalid', 60), ('0', 1), ('500', 120), ('90', 90)])
def test_budgets_have_safe_bounds(monkeypatch, value, expected):
    monkeypatch.setenv('SQL_TIMEOUT_SECONDS', value)
    assert budget_seconds('SQL_TIMEOUT_SECONDS', 60, 120) == expected
