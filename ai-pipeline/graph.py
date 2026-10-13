import time
from typing import TypedDict, Optional

from langgraph.graph import StateGraph, END

import llm_fallback
from agents import generator_agent
from schema_linker import link_schema, plan_query, CLARIFY_THRESHOLD
from validator import validate_sql

# ── Pipeline ──────────────────────────────────────────────────────────────────
# Local-first: zero external calls on the default path.
#
#   linker ──(confidence < 0.70)──────────────────────────────▶ END  CLARIFY
#     │
#   planner ─(no FK path)─────────────────────────────────────▶ END  CLARIFY
#     │
#   generator (Qwen, PRUNED schema)
#     │
#   validator (sqlglot, FULL schema) ─ APPROVED ──────────────▶ END  APPROVED
#     │   ▲                          ─ BLOCKED (never retried) ▶ END  BLOCKED
#     │   │ FIXABLE, attempts < 3
#     ▼   │
#   corrector (Qwen + previous SQL + validator errors)
#
#   FIXABLE after 3 attempts ─▶ fallback (only LLM_FALLBACK=on, once) ─▶ validator
#                            └▶ failed ─▶ END  FAILED
#
# Any exception in a node ends the run with status ERROR (never an HTTP 500).

MAX_ATTEMPTS = 3        # local generator attempts (first try + 2 corrections)

# Plan keys returned to the backend (the pruned schema stays internal)
PLAN_PUBLIC_KEYS = ('tables', 'joins', 'plan_steps', 'has_schema_issue', 'schema_issue_detail')


# ── Pipeline State ───────────────────────────────────────
class PipelineState(TypedDict, total=False):
    user_prompt:     str
    schema_json:     dict
    synonyms:        Optional[dict]
    intent:          Optional[dict]
    plan:            Optional[dict]
    pruned_schema:   Optional[dict]
    sql_query:       Optional[str]       # approved SQL, else the last attempted SQL
    validation:      Optional[dict]      # last validator result {status, sql, errors, trace}
    attempts:        list                # [{attempt, sql, status, errors, latency_ms, source}]
    stages:          list                # [{stage, latency_ms, payload}]
    reasoning_trace: list
    external_calls:  int
    fallback_used:   bool
    pending:         Optional[dict]      # SQL waiting for the validator {sql, latency_ms, source, ...}
    status:          str                 # RUNNING | APPROVED | CLARIFY | BLOCKED | FAILED | ERROR
    clarify_message: Optional[str]
    error:           Optional[str]


def _ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


def _stage(state: PipelineState, stage: str, latency_ms: int, payload: dict) -> list:
    return state.get('stages', []) + [{'stage': stage, 'latency_ms': latency_ms, 'payload': payload}]


def _error(state: PipelineState, where: str, exc: Exception) -> dict:
    msg = str(exc) or type(exc).__name__
    return {'status': 'ERROR', 'error': f"{where} failed: {msg}"}


def _public_plan(plan: dict) -> dict:
    return {k: plan.get(k) for k in PLAN_PUBLIC_KEYS}


# ── Node Functions ───────────────────────────────────────
async def node_linker(state: PipelineState) -> dict:
    started = time.perf_counter()
    try:
        intent = link_schema(state['user_prompt'], state['schema_json'], state.get('synonyms'))
    except Exception as e:
        return _error(state, 'Schema linking', e)

    update = {
        'intent': intent,
        'reasoning_trace': state.get('reasoning_trace', []) + list(intent.get('trace') or []),
        'stages': _stage(state, 'INTENT', _ms(started), {
            'intent':       intent.get('intent'),
            'confidence':   intent.get('confidence'),
            'target_table': intent.get('target_table'),
            'operations':   intent.get('operations'),
            'group_by':     intent.get('group_by'),
            'links':        intent.get('links'),
            'ambiguous':    intent.get('ambiguous'),
        }),
    }
    if (intent.get('confidence') or 0) < CLARIFY_THRESHOLD:
        update['status'] = 'CLARIFY'
        update['clarify_message'] = intent.get('ambiguity_hint') or 'Please rephrase your question.'
    return update


async def node_planner(state: PipelineState) -> dict:
    started = time.perf_counter()
    try:
        plan = plan_query(state['intent'], state['schema_json'])
    except Exception as e:
        return _error(state, 'Query planning', e)

    public = _public_plan(plan)
    update = {
        'plan': public,
        'pruned_schema': plan.get('pruned_schema_json') or state['schema_json'],
        'reasoning_trace': state.get('reasoning_trace', []) + list(plan.get('plan_steps') or []),
        'stages': _stage(state, 'PLAN', _ms(started), public),
    }
    if plan.get('has_schema_issue'):
        update['status'] = 'CLARIFY'
        update['clarify_message'] = plan.get('schema_issue_detail') or 'How are these tables related?'
    return update


async def _generate(state: PipelineState, correction: Optional[dict]) -> dict:
    return await generator_agent.run_generator_agent(
        state['user_prompt'], state.get('pruned_schema') or state['schema_json'], correction)


async def node_generator(state: PipelineState) -> dict:
    try:
        result = await _generate(state, None)
    except Exception as e:
        return _error(state, 'SQL generation', e)

    attempt = len(state.get('attempts', [])) + 1
    repairs = result.get('repairs') or []
    return {
        'pending':   {'sql': result['sql'], 'latency_ms': result['latency_ms'], 'source': 'local'},
        'sql_query': result['sql'],
        'reasoning_trace': state.get('reasoning_trace', []) + [f"Auto-repair: {r}." for r in repairs],
        'stages': _stage(state, 'GENERATED', result['latency_ms'],
                         {'attempt': attempt, 'sql': result['sql'], 'source': 'local',
                          'prompt_style': result.get('prompt_style'), 'repairs': repairs}),
    }


async def node_corrector(state: PipelineState) -> dict:
    last = state['attempts'][-1]
    correction = {'previous_sql': last['sql'], 'errors': last['errors']}
    try:
        result = await _generate(state, correction)
    except Exception as e:
        return _error(state, 'SQL correction', e)

    attempt = len(state['attempts']) + 1
    return {
        'pending':   {'sql': result['sql'], 'latency_ms': result['latency_ms'], 'source': 'local'},
        'sql_query': result['sql'],
        'reasoning_trace': state.get('reasoning_trace', []) + [
            f"Attempt {attempt}: re-prompting the model with the validator errors."] + [
            f"Auto-repair: {r}." for r in result.get('repairs') or []],
        'stages': _stage(state, 'CORRECTED', result['latency_ms'], {
            'attempt': attempt, 'previous_sql': last['sql'], 'errors': last['errors'],
            'sql': result['sql'], 'source': 'local',
            'prompt_style': result.get('prompt_style'), 'repairs': result.get('repairs') or []}),
    }


async def node_fallback(state: PipelineState) -> dict:
    """One external attempt after 3 failed local ones (LLM_FALLBACK=on only)."""
    started = time.perf_counter()
    last = state['attempts'][-1]
    try:
        result = llm_fallback.generate(state['user_prompt'], state['schema_json'],
                                       previous_sql=last['sql'], errors=last['errors'])
    except Exception as e:
        result = None
        print(f"[graph] LLM fallback raised {type(e).__name__}; treating as unavailable")

    if not result:
        return {'fallback_used': True, 'pending': None,
                'reasoning_trace': state.get('reasoning_trace', []) + [
                    'External fallback unavailable (off, capped or failed).']}

    latency = _ms(started)
    attempt = len(state['attempts']) + 1
    calls = state.get('external_calls', 0) + (0 if result.get('cached') else 1)
    return {
        'fallback_used':  True,
        'external_calls': calls,
        'pending':   {'sql': result['sql'], 'latency_ms': latency, 'source': 'external',
                      'cached': bool(result.get('cached'))},
        'sql_query': result['sql'],
        'reasoning_trace': state.get('reasoning_trace', []) + [
            f"Attempt {attempt}: external LLM fallback ({'cached' if result.get('cached') else 'live call'})."],
        'stages': _stage(state, 'GENERATED', latency, {
            'attempt': attempt, 'sql': result['sql'], 'source': 'external',
            'cached': bool(result.get('cached')),
            'tokens_in': result.get('tokens_in', 0), 'tokens_out': result.get('tokens_out', 0)}),
    }


async def node_validator(state: PipelineState) -> dict:
    started = time.perf_counter()
    pending = state['pending']
    try:
        validation = validate_sql(pending['sql'], state['schema_json'])
    except Exception as e:
        return _error(state, 'Validation', e)
    latency = _ms(started)

    attempt = len(state.get('attempts', [])) + 1
    status = validation['status']
    record = {'attempt': attempt, 'sql': pending['sql'], 'status': status,
              'errors': list(validation.get('errors') or []),
              'latency_ms': pending.get('latency_ms', 0), 'source': pending.get('source', 'local')}

    trace = [f"Attempt {attempt} ({record['source']}): validator {status}"
             + (f" - {'; '.join(record['errors'])}" if record['errors'] else '')]
    trace += [f"  {line}" for line in validation.get('trace') or []]

    stages = _stage(state, 'VALIDATED', latency, {
        'status': status, 'sql': validation.get('sql'), 'errors': record['errors'],
        'trace': validation.get('trace') or [], 'attempt': attempt})
    update = {
        'validation': validation,
        'attempts': state.get('attempts', []) + [record],
        'reasoning_trace': state.get('reasoning_trace', []) + trace,
        'pending': None,
    }

    if status == 'APPROVED':
        update['status'] = 'APPROVED'
        update['sql_query'] = validation['sql']
    elif status == 'BLOCKED':
        update['status'] = 'BLOCKED'
        update['error'] = '; '.join(record['errors']) or 'Blocked for safety'
        stages = stages + [{'stage': 'BLOCKED', 'latency_ms': 0,
                            'payload': {'attempt': attempt, 'sql': pending['sql'], 'errors': record['errors']}}]
    elif record['source'] == 'external':
        llm_fallback.forget(state['user_prompt'], state['schema_json'])   # never replay a bad answer
    update['stages'] = stages
    return update


async def node_failed(state: PipelineState) -> dict:
    last = (state.get('attempts') or [{}])[-1]
    n = len(state.get('attempts') or [])
    detail = '; '.join(last.get('errors') or []) or 'unknown error'
    return {'status': 'FAILED',
            'error': f"Could not produce valid SQL after {n} attempt{'s' if n != 1 else ''}: {detail}"}


# ── Routing ──────────────────────────────────────────────
def route_after_linker(state: PipelineState) -> str:
    return 'planner' if state['status'] == 'RUNNING' else 'end'


def route_after_planner(state: PipelineState) -> str:
    return 'generator' if state['status'] == 'RUNNING' else 'end'


def route_after_generation(state: PipelineState) -> str:
    return 'validator' if state['status'] == 'RUNNING' else 'end'


def route_after_fallback(state: PipelineState) -> str:
    return 'validator' if state.get('pending') else 'failed'


def route_after_validation(state: PipelineState) -> str:
    if state['status'] != 'RUNNING':                      # APPROVED, BLOCKED or ERROR
        return 'end'
    if len(state.get('attempts', [])) < MAX_ATTEMPTS:
        return 'retry'
    if not state.get('fallback_used') and llm_fallback.is_enabled():
        return 'fallback'
    return 'failed'


# ── Build Graph ──────────────────────────────────────────
def build_graph():
    graph = StateGraph(PipelineState)
    graph.add_node('linker',    node_linker)
    graph.add_node('planner',   node_planner)
    graph.add_node('generator', node_generator)
    graph.add_node('validator', node_validator)
    graph.add_node('corrector', node_corrector)
    graph.add_node('fallback',  node_fallback)
    graph.add_node('failed',    node_failed)

    graph.set_entry_point('linker')
    graph.add_conditional_edges('linker',    route_after_linker,     {'planner': 'planner', 'end': END})
    graph.add_conditional_edges('planner',   route_after_planner,    {'generator': 'generator', 'end': END})
    graph.add_conditional_edges('generator', route_after_generation, {'validator': 'validator', 'end': END})
    graph.add_conditional_edges('corrector', route_after_generation, {'validator': 'validator', 'end': END})
    graph.add_conditional_edges('validator', route_after_validation,
                                {'end': END, 'retry': 'corrector', 'fallback': 'fallback', 'failed': 'failed'})
    graph.add_conditional_edges('fallback',  route_after_fallback,   {'validator': 'validator', 'failed': 'failed'})
    graph.add_edge('failed', END)
    return graph.compile()


pipeline = build_graph()


# ── Entry point called from main.py ──────────────────────
async def run_pipeline(user_prompt: str, schema_json: dict, synonyms: Optional[dict] = None) -> dict:
    started = time.perf_counter()
    initial_state: PipelineState = {
        'user_prompt': user_prompt, 'schema_json': schema_json or {}, 'synonyms': synonyms or None,
        'intent': None, 'plan': None, 'pruned_schema': None, 'sql_query': None, 'validation': None,
        'attempts': [], 'stages': [], 'reasoning_trace': [], 'external_calls': 0,
        'fallback_used': False, 'pending': None, 'status': 'RUNNING',
        'clarify_message': None, 'error': None,
    }
    try:
        final = await pipeline.ainvoke(initial_state)
    except Exception as e:                                # graph-level failure: still a clean response
        final = {**initial_state, **_error(initial_state, 'Pipeline', e)}

    status = final.get('status')
    if status == 'RUNNING':                               # should be unreachable; never report RUNNING
        status = 'ERROR'
        final['error'] = final.get('error') or 'Pipeline ended without a result'

    generation_ms = sum(a.get('latency_ms', 0) for a in final.get('attempts') or [])
    return {
        'status':          status,
        'intent':          final.get('intent'),
        'plan':            final.get('plan'),
        'sql_query':       final.get('sql_query'),
        'validation':      final.get('validation'),
        'attempts':        final.get('attempts') or [],
        'reasoning_trace': final.get('reasoning_trace') or [],
        'stages':          final.get('stages') or [],
        'clarify_message': final.get('clarify_message'),
        'error':           final.get('error'),
        'external_calls':  final.get('external_calls', 0),
        'timings':         {'total_ms': _ms(started), 'generation_ms': generation_ms},
    }
