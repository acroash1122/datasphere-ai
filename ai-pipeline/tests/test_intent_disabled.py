"""The temporary rule-only mode never invokes AI intent interpretation."""
import asyncio
import json

import pytest

import graph
import hybrid_intent
from .hybrid_fixtures import SCHEMA, SIMPLE, COMPLEX, ABSENCE, COMPLEX_SQL, ABSENCE_SQL, complex_ir
from .test_simple_aggregate import REPORTED_SQL


def test_ai_intent_is_disabled_by_default(monkeypatch):
    monkeypatch.delenv('HYBRID_INTENT', raising=False)
    assert not hybrid_intent.enabled()


@pytest.mark.parametrize('question,sql', [(ABSENCE, ABSENCE_SQL), (COMPLEX, COMPLEX_SQL)])
def test_disabled_complex_requests_never_call_intent_model(monkeypatch, question, sql):
    monkeypatch.setenv('HYBRID_INTENT', 'off')
    monkeypatch.setattr(hybrid_intent, 'generate_interpretation', lambda _: pytest.fail('AI intent is disabled'))
    calls = []
    async def generator(*args):
        calls.append(args)
        return {'sql': sql, 'latency_ms': 0}
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline(question, SCHEMA))
    assert out['status'] == 'APPROVED', out
    assert len(calls) == 1
    assert out['semantic_diagnostics']['path'] == 'rules'
    assert out['semantic_diagnostics']['model_calls'] == 0
    assert 'AI_INTENT_DISABLED' in out['semantic_diagnostics']['reason_codes']


def test_disabling_ai_preserves_the_deterministic_student_query_fix(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'off')
    monkeypatch.setattr(hybrid_intent, 'generate_interpretation', lambda _: pytest.fail('AI intent is disabled'))
    async def generator(*args):
        return {'sql': REPORTED_SQL, 'latency_ms': 0}
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'APPROVED', out
    assert out['intent']['interpretation_source'] == 'rules'
    assert 'grades' in out['sql_query']
    assert any('Added missing metric table' in line for line in out['reasoning_trace'])


def test_disabled_mode_still_blocks_writes_before_generation(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'off')
    async def generator(*args):
        pytest.fail('Write request must not generate SQL')
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline('Delete all students', SCHEMA))
    assert out['status'] == 'BLOCKED' and not out['attempts']


def test_ai_interpretation_can_be_explicitly_reenabled_later(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'on')
    calls = []
    def interpret(payload):
        calls.append(payload)
        return json.dumps(complex_ir())
    async def generator(*args):
        return {'sql': COMPLEX_SQL, 'latency_ms': 0}
    monkeypatch.setattr(hybrid_intent, 'generate_interpretation', interpret)
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline(COMPLEX, SCHEMA))
    assert out['status'] == 'APPROVED' and len(calls) == 1
    assert out['intent']['interpretation_source'] == 'local_model'
