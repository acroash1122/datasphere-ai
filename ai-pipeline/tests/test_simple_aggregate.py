import asyncio
from copy import deepcopy

import pytest

import graph
from nl2sql_service import build_messages, build_notebook_prompt
from schema_linker import link_schema
from semantic_sql import check_requirements
from simple_aggregate import rule_aggregate_interpretation, repair_metric_owner
from validator import validate_sql
from .hybrid_fixtures import SCHEMA, SIMPLE, SIMPLE_SQL
from .test_hybrid_comparison import fixture_db


REPORTED_SQL = ('SELECT T1.course_name FROM courses AS T1 JOIN enrollments AS T2 '
                'ON T1.course_id = T2.course_id GROUP BY T1.course_name '
                'ORDER BY avg(T2.marks) DESC LIMIT 5')


def interpretation(schema=SCHEMA):
    return rule_aggregate_interpretation(SIMPLE, link_schema(SIMPLE, schema), schema)


def test_reported_failure_is_reproduced_with_real_owner_hint():
    result = validate_sql(REPORTED_SQL, SCHEMA)
    assert result['status'] == 'FIXABLE'
    assert "Unknown column 'marks'" in result['errors'][0]
    assert 'grades.marks' in result['errors'][0]


def test_simple_rule_interpretation_includes_metric_and_bridge_without_model():
    ir = interpretation()
    assert ir['metrics'][0]['column'] == 'grades.marks'
    assert set(ir['tables']) == {'grades', 'enrollments', 'courses'}
    assert ir['order_by'] == [{'metric': 'measure', 'direction': 'DESC'}]


def test_reported_sql_is_repaired_and_returns_expected_fixture_results():
    ir = interpretation()
    fixed, notes = repair_metric_owner(REPORTED_SQL, ir, SCHEMA)
    assert notes and fixed != REPORTED_SQL
    assert 'grades' in fixed and '"metric_source"."marks"' in fixed
    assert validate_sql(fixed, SCHEMA)['status'] == 'APPROVED'
    assert check_requirements(fixed, ir, SCHEMA)[0] == []
    db = fixture_db()
    try:
        assert db.execute(fixed).fetchall() == db.execute(SIMPLE_SQL).fetchall()
    finally:
        db.close()


@pytest.mark.parametrize('sql', [
    SIMPLE_SQL,
    REPORTED_SQL + '; DROP TABLE grades',
    'DELETE FROM grades',
    REPORTED_SQL.replace('GROUP BY', "WHERE T1.course_name = 'Databases' GROUP BY"),
    REPORTED_SQL.replace('JOIN enrollments', 'LEFT JOIN enrollments'),
    REPORTED_SQL.replace('T2.course_id', 'T2.student_id'),
    REPORTED_SQL.replace('avg(T2.marks)', 'SUM(T2.marks)'),
    REPORTED_SQL.replace('LIMIT 5', 'LIMIT 10'),
    REPORTED_SQL.replace('DESC', 'ASC'),
    REPORTED_SQL.replace('T1.course_name FROM', 'T1.course_name, T2.missing FROM'),
    'WITH x AS (' + REPORTED_SQL + ') SELECT * FROM x',
])
def test_unsafe_complex_conflicting_or_already_valid_sql_is_untouched(sql):
    assert repair_metric_owner(sql, interpretation(), SCHEMA) == (sql, [])


def test_no_owner_guess_when_two_tables_contain_metric():
    schema = deepcopy(SCHEMA)
    next(t for t in schema['tables'] if t['name'] == 'students')['columns'].append({'name': 'marks', 'type': 'integer'})
    assert repair_metric_owner(REPORTED_SQL, interpretation(), schema) == (REPORTED_SQL, [])


def test_no_guess_when_metric_owner_has_multiple_relationships():
    schema = deepcopy(SCHEMA)
    grades = next(t for t in schema['tables'] if t['name'] == 'grades')
    grades['columns'].append({'name': 'other_enrollment_id', 'type': 'integer', 'is_foreign_key': True,
                              'references_table': 'enrollments', 'references_column': 'enrollment_id'})
    assert repair_metric_owner(REPORTED_SQL, interpretation(), schema) == (REPORTED_SQL, [])


def test_filtered_or_complex_questions_do_not_use_simple_rule_repair():
    question = 'Show average marks per course with at least 10 distinct students.'
    assert rule_aggregate_interpretation(question, link_schema(question, SCHEMA), SCHEMA) is None


def test_rule_requirements_reach_both_prompt_styles():
    correction = {'interpretation': interpretation(), 'previous_sql': REPORTED_SQL,
                  'schema_hint': 'Use grades.marks and join grades.enrollment_id = enrollments.enrollment_id',
                  'errors': ['Missing metric owner']}
    for prompt in (build_messages(SIMPLE, SCHEMA, correction)[1]['content'],
                   build_notebook_prompt(SIMPLE, SCHEMA, correction)):
        assert 'grades.marks' in prompt
        assert 'grades.enrollment_id = enrollments.enrollment_id' in prompt


def test_graph_repairs_the_actual_failed_output_and_still_validates(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'on')
    calls = []
    async def generator(question, schema, correction=None):
        calls.append(correction)
        return {'sql': REPORTED_SQL, 'latency_ms': 0}
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    monkeypatch.setattr(graph.hybrid_intent, 'generate_interpretation', lambda _: pytest.fail('Simple request must not call intent model'))
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'APPROVED', out
    assert len(calls) == 1 and calls[0]['interpretation']['metrics'][0]['column'] == 'grades.marks'
    assert out['validation']['status'] == 'APPROVED'
    assert any('Added missing metric table grades' in line for line in out['reasoning_trace'])


def test_simple_semantic_checks_reject_valid_sql_with_wrong_measure(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'on')
    async def generator(*args):
        return {'sql': SIMPLE_SQL.replace('AVG(g.marks)', 'MAX(g.marks)'), 'latency_ms': 0}
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'FAILED'
    assert all(a['status'] == 'FIXABLE' for a in out['attempts'])


def test_write_stays_blocked_with_simple_interpretation(monkeypatch):
    monkeypatch.setenv('HYBRID_INTENT', 'on')
    async def generator(*args):
        return {'sql': REPORTED_SQL + '; DROP TABLE grades', 'latency_ms': 0}
    monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generator)
    out = asyncio.run(graph.run_pipeline(SIMPLE, SCHEMA))
    assert out['status'] == 'BLOCKED' and len(out['attempts']) == 1
