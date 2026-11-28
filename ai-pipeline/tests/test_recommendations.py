import asyncio
import json
from unittest.mock import Mock
import pytest
from fastapi.testclient import TestClient
import recommendations as r
import main


def schema():
    return r.RecommendationRequest(tables=[
        {'name': 'sensors', 'columns': [{'name': 'id', 'type': 'integer', 'is_primary_key': True}]},
        {'name': 'readings', 'columns': [
            {'name': 'id', 'type': 'integer', 'is_primary_key': True},
            {'name': 'sensor_id', 'type': 'integer', 'is_foreign_key': True,
             'references_table': 'sensors', 'references_column': 'id', 'references_schema': 'public'},
            {'name': 'zone', 'type': 'text', 'nullable': True},
            {'name': 'value', 'type': 'numeric'},
            {'name': 'recorded_at', 'type': 'timestamp without time zone'},
        ]},
    ])


def run(s):
    return asyncio.run(r.recommend(s))


def test_grounded_balanced_distinct_and_no_sql(monkeypatch):
    pipeline = Mock(side_effect=AssertionError('SQL pipeline must never run'))
    monkeypatch.setattr(main, 'run_pipeline', pipeline)
    result = run(schema())
    assert 5 <= len(result.recommendations) <= 8
    assert len({x.question for x in result.recommendations}) == len(result.recommendations)
    assert {'overview', 'grouping', 'summary', 'trend', 'ranking', 'quality', 'relationship'} <= {x.category for x in result.recommendations}
    allowed = {t.name: {c.name for c in t.columns} for t in schema().tables}
    for suggestion in result.recommendations:
        for ref in suggestion.references:
            assert ref.table in allowed
            assert set(ref.columns) <= allowed[ref.table]
        assert 'revenue' not in suggestion.question
        assert 'sql' not in suggestion.model_dump()
    pipeline.assert_not_called()


@pytest.mark.parametrize('declared,target_schema', [(False, 'public'), (True, 'private'), (True, None)])
def test_no_inferred_or_cross_schema_relationships(declared, target_schema):
    s = schema()
    c = s.tables[1].columns[1]
    c.is_foreign_key, c.references_schema = declared, target_schema
    assert not any(x.category == 'relationship' for x in r.candidates(s))


def test_missing_target_and_composite_pk_are_excluded():
    s = schema()
    s.tables[0].columns.append(r.Column(name='other_key', type='integer', is_primary_key=True))
    assert not any(x.category == 'relationship' for x in r.candidates(s))
    s.tables.pop(0)
    assert not any(x.category == 'relationship' for x in r.candidates(s))


@pytest.mark.parametrize('tables,expected', [([], 0), ([{'name': 'empty', 'columns': []}], 0),
    ([{'name': 'entities', 'columns': [{'name': 'id', 'type': 'uuid', 'is_primary_key': True}]}], 1)])
def test_empty_and_insufficient(tables, expected):
    assert len(run(r.RecommendationRequest(tables=tables)).recommendations) == expected


@pytest.mark.parametrize('output', ['broken', '{}', '["unknown"]', '[3]', '[]', '[{"question":"invent profit"}]'])
def test_unusable_provider_falls_back(monkeypatch, output):
    monkeypatch.setattr(r.llm_fallback, 'is_enabled', lambda: True)
    monkeypatch.setattr(r.llm_fallback, 'select_recommendation_ids', lambda _: output)
    assert run(schema()).source == 'template'


def test_provider_dedupes_ids_and_cannot_replace_text(monkeypatch):
    monkeypatch.setattr(r.llm_fallback, 'is_enabled', lambda: True)
    def choose(pool):
        return json.dumps([pool[-1]['id'], pool[-1]['id']])
    monkeypatch.setattr(r.llm_fallback, 'select_recommendation_ids', choose)
    result = run(schema())
    assert result.source == 'model'
    assert len({x.id for x in result.recommendations}) == len(result.recommendations)
    assert all(x in r.candidates(schema()) for x in result.recommendations)


def test_provider_exception_and_timeout_fall_back(monkeypatch):
    monkeypatch.setattr(r.llm_fallback, 'is_enabled', lambda: True)
    monkeypatch.setattr(r.llm_fallback, 'select_recommendation_ids', Mock(side_effect=RuntimeError('secret')))
    assert run(schema()).source == 'template'
    async def timeout(coro, **kwargs):
        coro.close()
        raise asyncio.TimeoutError
    monkeypatch.setattr(r.asyncio, 'wait_for', timeout)
    assert run(schema()).source == 'template'


def test_internal_endpoint_auth_limits_and_no_model_loading(monkeypatch):
    loading = Mock(side_effect=AssertionError('do not load SQL model'))
    monkeypatch.setattr(main, 'start_model_loading', loading)
    client = TestClient(main.app)
    body = schema().model_dump()
    assert client.post('/recommendations', json=body).status_code == 401
    response = client.post('/recommendations', headers={'x-service-key': 'test-service-key'}, json=body)
    assert response.status_code == 200
    assert response.json()['generation_version'] == r.VERSION
    assert client.post('/recommendations', headers={'x-service-key': 'test-service-key'}, json={'tables': body['tables'] * 21}).status_code == 422
    loading.assert_not_called()


def test_provider_uses_existing_cap_and_bounded_timeout(monkeypatch):
    import llm_fallback as llm
    llm.reset_state()
    monkeypatch.setattr(llm, 'is_enabled', lambda: True)
    monkeypatch.setenv('LLM_DAILY_CAP', '1')
    call = Mock(return_value=('[]', 1, 1))
    monkeypatch.setattr(llm, '_call_openai', call)
    assert llm.select_recommendation_ids([]) == '[]'
    assert llm.select_recommendation_ids([]) is None
    assert call.call_args.kwargs == {'timeout_limit': 8.0}
    llm.reset_state()
