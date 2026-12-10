"""
Tests for the LangGraph pipeline (plan steps 2.4 wiring + 3.2 validator node and
self-correction loop), the optional LLM fallback rule, and the FastAPI service.
The Qwen generator is always mocked: no model, no network, no database.
"""
import asyncio
import uuid

import pytest
from fastapi.testclient import TestClient

import graph
import llm_fallback
import main
from agents import generator_agent


# ── Demo schema (API_CONTRACT.md §5, backend schema_json shape) ──────────────

def col(name, type_, pk=False, fk=None):
    return {
        'name': name, 'type': type_, 'nullable': not pk,
        'is_primary_key': pk, 'is_foreign_key': bool(fk),
        'references_table': fk[0] if fk else None,
        'references_column': fk[1] if fk else None,
    }


DEMO_SCHEMA = {'tables': [
    {'name': 'customers', 'columns': [
        col('id', 'integer', pk=True), col('name', 'text'), col('email', 'text'),
        col('city', 'text'), col('region', 'text'),
        col('created_at', 'timestamp with time zone')]},
    {'name': 'products', 'columns': [
        col('id', 'integer', pk=True), col('name', 'text'),
        col('category', 'text'), col('price', 'numeric')]},
    {'name': 'orders', 'columns': [
        col('id', 'integer', pk=True), col('customer_id', 'integer', fk=('customers', 'id')),
        col('order_date', 'date'), col('status', 'text'), col('total', 'numeric')]},
    {'name': 'order_items', 'columns': [
        col('id', 'integer', pk=True), col('order_id', 'integer', fk=('orders', 'id')),
        col('product_id', 'integer', fk=('products', 'id')),
        col('quantity', 'integer'), col('unit_price', 'numeric')]},
]}

# Same schema plus a table with no FK to anything (no join path).
ISLAND_SCHEMA = {'tables': DEMO_SCHEMA['tables'] + [
    {'name': 'warehouses', 'columns': [col('id', 'integer', pk=True), col('location', 'text')]},
]}

QUESTION = 'total revenue by city'
GOOD_SQL = ('SELECT c.city, SUM(o.total) AS revenue FROM orders o '
            'JOIN customers c ON o.customer_id = c.id GROUP BY c.city')
BAD_COLUMN_SQL = ('SELECT c.city, SUM(o.amount) AS revenue FROM orders o '
                  'JOIN customers c ON o.customer_id = c.id GROUP BY c.city')
BAD_TABLE_SQL = 'SELECT city, SUM(total) FROM order_totals GROUP BY city'
DESTRUCTIVE_SQL = 'SELECT 1; DROP TABLE orders'


# ── Fakes ─────────────────────────────────────────────────────────────────────

class FakeGenerator:
    """Stands in for nl2sql_service.generate_sql; returns queued SQL strings in order."""

    def __init__(self, outputs, error=None):
        self.outputs = list(outputs)
        self.error = error
        self.calls = []                     # [(question, schema, correction)]

    def __call__(self, question, schema_json, correction=None):
        self.calls.append((question, schema_json, correction))
        if self.error:
            raise self.error
        sql = self.outputs.pop(0) if len(self.outputs) > 1 else self.outputs[0]
        return {'sql': sql, 'latency_ms': 7, 'raw': sql}


@pytest.fixture
def fake_gen(monkeypatch):
    def _install(*outputs, error=None):
        fake = FakeGenerator(outputs or [''], error=error)
        monkeypatch.setattr(generator_agent, 'generate_sql', fake)
        return fake
    return _install


@pytest.fixture(autouse=True)
def _fallback_off(monkeypatch):
    """Every test starts in local mode with a clean fallback cache and no real HTTP."""
    monkeypatch.setenv('LLM_FALLBACK', 'off')
    monkeypatch.setenv('OPENAI_API_KEY', '')
    monkeypatch.delenv('LLM_CACHE_FILE', raising=False)
    monkeypatch.delenv('LLM_DAILY_CAP', raising=False)
    llm_fallback.reset_state()

    def _no_network(messages):
        raise AssertionError('test tried to call the real external LLM')
    monkeypatch.setattr(llm_fallback, '_call_openai', _no_network)
    yield
    llm_fallback.reset_state()


@pytest.fixture
def fallback_on(monkeypatch):
    """LLM_FALLBACK=on with a mocked HTTP call; returns the list of recorded calls."""
    monkeypatch.setenv('LLM_FALLBACK', 'on')
    monkeypatch.setenv('OPENAI_API_KEY', 'sk-test-not-real')
    calls = []

    def _install(answer=GOOD_SQL, tokens=(120, 30)):
        def _fake_call(messages):
            calls.append(messages)
            return answer, tokens[0], tokens[1]
        monkeypatch.setattr(llm_fallback, '_call_openai', _fake_call)
        return calls
    return _install


def run(question=QUESTION, schema=DEMO_SCHEMA, synonyms=None):
    return asyncio.run(graph.run_pipeline(question, schema, synonyms))


def stage_names(result):
    return [s['stage'] for s in result['stages']]


# ── Happy path + self-correction ─────────────────────────────────────────────

def test_first_attempt_approved(fake_gen):
    gen = fake_gen(GOOD_SQL)
    r = run()
    assert r['status'] == 'APPROVED'
    assert len(gen.calls) == 1
    assert 'LIMIT 1000' in r['sql_query']
    assert r['validation']['status'] == 'APPROVED'
    assert [a['status'] for a in r['attempts']] == ['APPROVED']
    assert stage_names(r) == ['INTENT', 'PLAN', 'GENERATED', 'VALIDATED']
    assert r['external_calls'] == 0
    assert r['timings']['total_ms'] >= 0
    assert r['plan']['tables'] == ['orders', 'customers']
    assert 'pruned_schema_json' not in r['plan']


def test_fixable_is_corrected_then_approved(fake_gen):
    gen = fake_gen(BAD_COLUMN_SQL, GOOD_SQL)
    r = run()
    assert r['status'] == 'APPROVED'
    assert len(gen.calls) == 2
    assert [a['status'] for a in r['attempts']] == ['FIXABLE', 'APPROVED']
    assert [a['attempt'] for a in r['attempts']] == [1, 2]
    assert stage_names(r) == ['INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'VALIDATED']

    # The corrector re-prompts with the failed SQL and the validator's errors
    first_correction = gen.calls[0][2]
    correction = gen.calls[1][2]
    assert first_correction is None
    assert correction['previous_sql'] == BAD_COLUMN_SQL
    assert correction['errors'] == r['attempts'][0]['errors']
    assert any('amount' in e for e in correction['errors'])


def test_approved_on_third_attempt(fake_gen):
    gen = fake_gen(BAD_TABLE_SQL, BAD_COLUMN_SQL, GOOD_SQL)
    r = run()
    assert r['status'] == 'APPROVED'
    assert len(gen.calls) == 3
    assert [a['status'] for a in r['attempts']] == ['FIXABLE', 'FIXABLE', 'APPROVED']


def test_three_fixable_attempts_fail(fake_gen):
    gen = fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert r['status'] == 'FAILED'
    assert len(gen.calls) == 3                     # max 3 attempts total, never a 4th
    assert len(r['attempts']) == 3
    assert all(a['status'] == 'FIXABLE' for a in r['attempts'])
    assert r['sql_query'] == BAD_COLUMN_SQL        # last attempted SQL, never executed
    assert r['validation']['status'] == 'FIXABLE'
    assert r['error'].startswith('Could not produce valid SQL after 3 attempts')
    assert stage_names(r).count('CORRECTED') == 2


def test_generator_gets_pruned_schema_validator_gets_full(fake_gen):
    # Validator must check against the FULL schema: a column outside the pruned
    # tables (products.category) is still a real column, so this SQL is APPROVED.
    sql = 'SELECT c.city, SUM(o.total) FROM orders o JOIN customers c ON o.customer_id = c.id GROUP BY c.city'
    gen = fake_gen(sql)
    r = run()
    pruned = gen.calls[0][1]
    assert sorted(t['name'] for t in pruned['tables']) == ['customers', 'orders']
    assert r['status'] == 'APPROVED'

    gen = fake_gen('SELECT category, COUNT(*) FROM products GROUP BY category')
    r = run()
    assert r['status'] == 'APPROVED'               # full schema used for validation


def test_reasoning_trace_has_plan_and_validation(fake_gen):
    fake_gen(BAD_COLUMN_SQL, GOOD_SQL)
    r = run()
    trace = '\n'.join(r['reasoning_trace'])
    assert 'Start from the orders table.' in trace
    assert 'Attempt 1 (local): validator FIXABLE' in trace
    assert 'Attempt 2 (local): validator APPROVED' in trace
    assert 'read-only check passed' in trace


# ── BLOCKED is final ──────────────────────────────────────────────────────────

def test_blocked_is_never_retried(fake_gen):
    gen = fake_gen(DESTRUCTIVE_SQL, GOOD_SQL)
    r = run()
    assert r['status'] == 'BLOCKED'
    assert len(gen.calls) == 1
    assert len(r['attempts']) == 1
    assert r['validation']['status'] == 'BLOCKED'
    assert r['validation'].get('sql') is None
    assert stage_names(r) == ['INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'BLOCKED']
    assert r['error']


def test_blocked_on_retry_stops_loop(fake_gen):
    gen = fake_gen(BAD_COLUMN_SQL, 'DELETE FROM orders', GOOD_SQL)
    r = run()
    assert r['status'] == 'BLOCKED'
    assert len(gen.calls) == 2
    assert [a['status'] for a in r['attempts']] == ['FIXABLE', 'BLOCKED']


def test_blocked_never_reaches_fallback(fake_gen, fallback_on):
    calls = fallback_on()
    fake_gen(DESTRUCTIVE_SQL)
    r = run()
    assert r['status'] == 'BLOCKED'
    assert calls == []
    assert r['external_calls'] == 0


# ── CLARIFY paths (generator never called) ───────────────────────────────────

def test_ambiguous_question_clarifies_without_generating(fake_gen):
    gen = fake_gen(GOOD_SQL)
    r = run('show name')
    assert r['status'] == 'CLARIFY'
    assert gen.calls == []
    assert r['clarify_message'].startswith('Did you mean')
    assert r['attempts'] == []
    assert stage_names(r) == ['INTENT']
    assert r['intent']['confidence'] < 0.70


def test_unknown_words_clarify(fake_gen):
    gen = fake_gen(GOOD_SQL)
    r = run('how many widgets were sold')
    assert r['status'] == 'CLARIFY'
    assert gen.calls == []
    assert 'widget' in r['clarify_message']


def test_no_fk_path_clarifies(fake_gen):
    gen = fake_gen(GOOD_SQL)
    r = run('total revenue by warehouse location', ISLAND_SCHEMA)
    assert r['status'] == 'CLARIFY'
    assert gen.calls == []
    assert 'foreign-key path' in r['clarify_message']
    assert r['plan']['has_schema_issue'] is True
    assert stage_names(r) == ['INTENT', 'PLAN']


def test_synonyms_are_passed_to_linker(fake_gen):
    fake_gen('SELECT SUM(price) FROM products')
    r = run('total turnover', synonyms={'turnover': 'products.price'})
    assert r['intent']['links'].get('turnover') == ['products.price']
    assert r['status'] == 'APPROVED'


# ── Errors never become HTTP 500s ────────────────────────────────────────────

def test_generator_exception_returns_error(fake_gen):
    fake_gen(error=RuntimeError('Model failed to load: Adapter directory not found'))
    r = run()
    assert r['status'] == 'ERROR'
    assert 'Model failed to load' in r['error']
    assert r['attempts'] == []


def test_corrector_exception_returns_error(monkeypatch):
    def flaky(question, schema_json, correction=None):
        if correction:
            raise RuntimeError('CUDA out of memory')
        return {'sql': BAD_COLUMN_SQL, 'latency_ms': 1, 'raw': ''}
    monkeypatch.setattr(generator_agent, 'generate_sql', flaky)
    r = run()
    assert r['status'] == 'ERROR'
    assert 'CUDA out of memory' in r['error']
    assert len(r['attempts']) == 1


# ── LLM fallback rule ─────────────────────────────────────────────────────────

def test_fallback_off_makes_zero_external_calls(fake_gen, monkeypatch):
    spy = []
    monkeypatch.setattr(llm_fallback, 'generate', lambda *a, **k: spy.append(a) or None)
    fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert r['status'] == 'FAILED'
    assert spy == []
    assert r['external_calls'] == 0
    assert llm_fallback.mode() == 'off'


def test_fallback_on_without_key_stays_off(fake_gen, monkeypatch):
    monkeypatch.setenv('LLM_FALLBACK', 'on')
    monkeypatch.setenv('OPENAI_API_KEY', '')
    fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert r['status'] == 'FAILED'
    assert r['external_calls'] == 0
    assert llm_fallback.mode() == 'off'


def test_fallback_on_not_called_when_local_succeeds(fake_gen, fallback_on):
    calls = fallback_on()
    fake_gen(BAD_COLUMN_SQL, GOOD_SQL)
    r = run()
    assert r['status'] == 'APPROVED'
    assert calls == []
    assert r['external_calls'] == 0


def test_fallback_called_only_after_three_local_failures(fake_gen, fallback_on):
    calls = fallback_on()
    gen = fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert len(gen.calls) == 3                     # all three local attempts happened first
    assert len(calls) == 1
    assert r['status'] == 'APPROVED'
    assert r['external_calls'] == 1
    assert [a['source'] for a in r['attempts']] == ['local', 'local', 'local', 'external']
    assert r['attempts'][-1]['status'] == 'APPROVED'
    ext = [s for s in r['stages'] if s['stage'] == 'GENERATED' and s['payload']['source'] == 'external']
    assert ext and ext[0]['payload']['tokens_in'] == 120 and ext[0]['payload']['tokens_out'] == 30
    # The fallback sees the last failed SQL and its errors
    assert BAD_COLUMN_SQL in calls[0][1]['content']


def test_fallback_answer_is_validated_again(fake_gen, fallback_on):
    calls = fallback_on(answer='DROP TABLE orders')
    fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert len(calls) == 1
    assert r['status'] == 'BLOCKED'
    assert r['attempts'][-1]['source'] == 'external'


def test_fallback_fixable_answer_fails_and_is_not_cached(fake_gen, fallback_on):
    calls = fallback_on(answer=BAD_TABLE_SQL)
    fake_gen(BAD_COLUMN_SQL)
    r = run()
    assert r['status'] == 'FAILED'
    assert len(r['attempts']) == 4
    r = run()                                      # bad answer was evicted: called again
    assert len(calls) == 2


def test_fallback_cache_hit_makes_no_external_call(fake_gen, fallback_on):
    calls = fallback_on()
    fake_gen(BAD_COLUMN_SQL)
    first = run()
    second = run()
    assert len(calls) == 1
    assert first['external_calls'] == 1
    assert second['external_calls'] == 0
    assert second['status'] == 'APPROVED'
    assert second['stages'][-2]['payload']['cached'] is True


def test_fallback_daily_cap(fake_gen, fallback_on, monkeypatch):
    monkeypatch.setenv('LLM_DAILY_CAP', '1')
    calls = fallback_on()
    fake_gen(BAD_COLUMN_SQL)
    assert run()['external_calls'] == 1
    r = run('average order total')                 # different question: cache miss, cap reached
    assert len(calls) == 1
    assert r['status'] == 'FAILED'
    assert r['external_calls'] == 0


def test_fallback_file_cache(fake_gen, fallback_on, monkeypatch, tmp_path):
    cache = tmp_path / 'llm_cache.json'
    monkeypatch.setenv('LLM_CACHE_FILE', str(cache))
    calls = fallback_on()
    fake_gen(BAD_COLUMN_SQL)
    run()
    assert cache.is_file()
    assert 'sk-test' not in cache.read_text(encoding='utf-8')
    llm_fallback.reset_state()                     # simulate a restart: memory gone, file kept
    r = run()
    assert len(calls) == 1
    assert r['external_calls'] == 0


def test_fallback_http_error_returns_none(monkeypatch):
    monkeypatch.setenv('LLM_FALLBACK', 'on')
    monkeypatch.setenv('OPENAI_API_KEY', 'sk-test-not-real')

    def boom(messages):
        raise ConnectionError('network down')
    monkeypatch.setattr(llm_fallback, '_call_openai', boom)
    assert llm_fallback.generate(QUESTION, DEMO_SCHEMA) is None


def test_default_path_imports_no_langchain():
    import sys
    assert 'langchain_openai' not in sys.modules
    assert not hasattr(graph, 'run_intent_agent')


# ── FastAPI service ───────────────────────────────────────────────────────────

KEY = {'x-service-key': 'test-service-key'}
BODY = {'user_prompt': QUESTION, 'schema_json': DEMO_SCHEMA, 'connection_id': str(uuid.uuid4())}


@pytest.fixture
def client():
    with TestClient(main.app) as c:                # runs lifespan; MODEL_PRELOAD=false in conftest
        yield c


def test_health_without_preload(client):
    r = client.get('/health')
    assert r.status_code == 200
    body = r.json()
    assert body['status'] == 'ok'
    assert body['model_backend'] == 'transformers'
    assert body['device'] in ('cpu', 'cuda')
    assert body['llm_fallback'] == 'off'
    assert body['model_loading'] is False
    assert {'model_loaded', 'dtype', 'model_error'} <= set(body)


def test_health_reports_fallback_on(client, monkeypatch):
    monkeypatch.setenv('LLM_FALLBACK', 'on')
    monkeypatch.setenv('OPENAI_API_KEY', 'sk-test-not-real')
    assert client.get('/health').json()['llm_fallback'] == 'on'


def test_run_rejects_bad_service_key(client, fake_gen):
    gen = fake_gen(GOOD_SQL)
    assert client.post('/pipeline/run', json=BODY, headers={'x-service-key': 'wrong'}).status_code == 401
    assert client.post('/pipeline/run', json=BODY).status_code == 401
    assert gen.calls == []


def test_run_accepts_internal_service_key_alias(client, fake_gen, monkeypatch):
    monkeypatch.setenv('INTERNAL_SERVICE_KEY', 'alias-key')
    fake_gen(GOOD_SQL)
    r = client.post('/pipeline/run', json=BODY, headers={'x-service-key': 'alias-key'})
    assert r.status_code == 200


def test_run_rejects_everything_when_no_key_configured(client, fake_gen, monkeypatch):
    monkeypatch.setenv('API_SECRET_KEY', '')
    fake_gen(GOOD_SQL)
    assert client.post('/pipeline/run', json=BODY, headers={'x-service-key': ''}).status_code == 401


def test_run_echoes_trace_id_and_returns_stages(client, fake_gen):
    fake_gen(BAD_COLUMN_SQL, GOOD_SQL)
    trace_id = str(uuid.uuid4())
    r = client.post('/pipeline/run', json=BODY, headers={**KEY, 'X-Trace-Id': trace_id})
    assert r.status_code == 200
    body = r.json()
    assert body['trace_id'] == trace_id
    assert body['status'] == 'APPROVED'
    assert [s['stage'] for s in body['stages']] == \
        ['INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'VALIDATED']
    assert body['attempts'][0]['latency_ms'] == 7
    assert body['external_calls'] == 0
    assert 'total_ms' in body['timings']
    for key in ('intent', 'plan', 'sql_query', 'validation', 'reasoning_trace', 'clarify_message', 'error'):
        assert key in body


def test_run_generates_trace_id_when_missing(client, fake_gen):
    fake_gen(GOOD_SQL)
    body = client.post('/pipeline/run', json=BODY, headers=KEY).json()
    uuid.UUID(body['trace_id'])


def test_run_with_synonyms_body(client, fake_gen):
    fake_gen('SELECT SUM(price) FROM products')
    body = client.post('/pipeline/run', headers=KEY, json={
        **BODY, 'user_prompt': 'total turnover', 'synonyms': {'turnover': 'products.price'}}).json()
    assert body['status'] == 'APPROVED'


def test_run_model_unavailable_returns_error_not_500(client, fake_gen):
    fake_gen(error=RuntimeError('Model failed to load: FileNotFoundError'))
    r = client.post('/pipeline/run', json=BODY, headers=KEY)
    assert r.status_code == 200
    assert r.json()['status'] == 'ERROR'
    assert 'Model failed to load' in r.json()['error']


def test_run_clarify_over_http(client, fake_gen):
    gen = fake_gen(GOOD_SQL)
    body = client.post('/pipeline/run', json={**BODY, 'user_prompt': 'show name'}, headers=KEY).json()
    assert body['status'] == 'CLARIFY'
    assert body['clarify_message']
    assert gen.calls == []


def test_retrieve_all_students_reaches_generation_and_read_only_validation(client, fake_gen):
    school = {'tables': [{'name': 'students', 'columns': [
        col('student_id', 'integer', pk=True), col('full_name', 'text'), col('department', 'text'),
    ]}]}
    gen = fake_gen('SELECT * FROM students')
    body = client.post('/pipeline/run', headers=KEY, json={
        **BODY, 'user_prompt': 'Retrieve all records from the students table.', 'schema_json': school,
    }).json()
    assert body['status'] == 'APPROVED', body
    assert body['intent']['intent'] == 'LIST'
    assert body['intent']['confidence'] == 1.0
    assert body['plan']['tables'] == ['students']
    assert len(gen.calls) == 1
    assert ' '.join(body['sql_query'].split()) == 'SELECT * FROM students LIMIT 1000'
    assert body['validation']['status'] == 'APPROVED'
    assert body['external_calls'] == 0
