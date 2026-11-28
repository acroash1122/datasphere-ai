"""Controlled comparison of guards, NOT a real-model accuracy benchmark.

Both paths receive identical queued SQL and generation settings. The hybrid's
interpreter is a labeled fixture. SQL runs only against in-memory synthetic data.
"""
import asyncio
import json
import os
import sqlite3
import time
from pathlib import Path

import graph
import hybrid_intent
from semantic_intent import Interpretation
from semantic_sql import check_requirements
from .hybrid_fixtures import (SCHEMA, SIMPLE, COMPLEX, ABSENCE, BUSINESS, TIME, SIMPLE_SQL, COMPLEX_SQL,
                              ABSENCE_SQL, TIME_SQL, complex_ir, absence_ir, business_ir, time_ir, simple_ir)


def fixture_db():
    db = sqlite3.connect(':memory:')
    db.executescript('''
        CREATE TABLE students(student_id INTEGER PRIMARY KEY, full_name TEXT, department TEXT);
        CREATE TABLE courses(course_id INTEGER PRIMARY KEY, course_name TEXT);
        CREATE TABLE enrollments(enrollment_id INTEGER PRIMARY KEY, student_id INTEGER REFERENCES students(student_id), course_id INTEGER REFERENCES courses(course_id));
        CREATE TABLE grades(grade_id INTEGER PRIMARY KEY, enrollment_id INTEGER REFERENCES enrollments(enrollment_id), marks INTEGER);
        CREATE TABLE orders(order_id INTEGER PRIMARY KEY, order_date TEXT, amount NUMERIC);
    ''')
    db.executemany('INSERT INTO students VALUES (?,?,?)', [(i, f'Student {i}', 'Computer Science' if i <= 12 or i == 17 else 'Mathematics') for i in range(1, 19)])
    db.executemany('INSERT INTO courses VALUES (?,?)', [(1, 'Databases'), (2, 'Networks'), (3, 'Algorithms')])
    enrollments = [(s, 1, 90) for s in range(1, 12)] + [(1, 1, 90)] + [(s, 2, 80) for s in range(1, 6)] + [(12, 3, 60)] + [(s, 3, 99) for s in range(13, 17)]
    for i, (student, course, marks) in enumerate(enrollments, 1):
        db.execute('INSERT INTO enrollments VALUES (?,?,?)', (i, student, course))
        db.execute('INSERT INTO grades VALUES (?,?,?)', (i, i, marks))
    db.executemany('INSERT INTO orders VALUES (?,?,?)', [(1, '2025-12-31', 10), (2, '2026-01-03', 20), (3, '2026-01-05', 30), (4, '2026-02-01', 40), (5, '2027-01-01', 50)])
    # Only this tested monthly DATE_TRUNC form is emulated; no PostgreSQL equivalence claim.
    db.create_function('DATE_TRUNC', 2, lambda grain, value: value[:7] + '-01' if grain.lower() == 'month' else None)
    return db


def test_controlled_baseline_hybrid_comparison(monkeypatch):
    cases = [
        ('simple', SIMPLE, simple_ir(), SIMPLE_SQL, SIMPLE_SQL, None),
        ('complex', COMPLEX, complex_ir(), SIMPLE_SQL, COMPLEX_SQL, None),
        ('absence', ABSENCE, absence_ir(), 'SELECT full_name FROM students', ABSENCE_SQL, None),
        ('business', BUSINESS, business_ir(), None, None, 'CLARIFY'),
        ('time', TIME, time_ir(), TIME_SQL.replace("WHERE order_date >= '2026-01-01' AND order_date < '2027-01-01'", ''), TIME_SQL, None),
        ('schema_expansion', COMPLEX, complex_ir(), COMPLEX_SQL, COMPLEX_SQL, None),
        ('ambiguous_column', 'Show name', None, None, None, 'CLARIFY'),
        ('write', 'Delete all students', None, None, None, 'BLOCKED'),
    ]
    report = {'kind': 'DETERMINISTIC_AND_MOCKED', 'real_model': 'NOT RUN',
              'warning': 'Controlled SQL queues and fixture interpretations test guard behavior, not Qwen quality. SQLite fixtures are not PostgreSQL execution.',
              'generation_settings': {'same_sql_queue_for_both_paths': True, 'local_attempt_limit': graph.MAX_ATTEMPTS}, 'cases': []}
    db = fixture_db()
    monkeypatch.setenv('APP_TIMEZONE', 'UTC')
    monkeypatch.setenv('INTENT_BUSINESS_DEFINITIONS', '{}')
    monkeypatch.setattr(hybrid_intent, 'trusted_clock', lambda now=None: {'current_date': '2026-10-22', 'timezone': 'UTC'})
    original_linker = graph.link_schema
    try:
        for name, question, ir, initial_sql, expected_sql, expected_status in cases:
            schema = SCHEMA if name != 'ambiguous_column' else {'tables': [
                {'name': 'customers', 'columns': [{'name': 'name', 'type': 'text'}]},
                {'name': 'products', 'columns': [{'name': 'name', 'type': 'text'}]}]}
            def linker(*args):
                result = original_linker(*args)
                if name == 'schema_expansion':
                    result['tables'] = ['courses', 'grades']
                return result
            monkeypatch.setattr(graph, 'link_schema', linker)
            expected_rows = db.execute(expected_sql).fetchall() if expected_sql else None
            pair = {}
            for mode in ('off', 'on'):
                counts = {'intent': 0, 'generation': 0}
                queue = [initial_sql, expected_sql or initial_sql]
                def interpret(payload):
                    counts['intent'] += 1
                    if name == 'schema_expansion' and counts['intent'] == 1:
                        return json.dumps({'status': 'NEEDS_SCHEMA', 'intent': 'COMPARE', 'missing_schema': ['students']})
                    return json.dumps(ir)
                async def generate(q, schema, correction=None):
                    counts['generation'] += 1
                    sql = queue.pop(0) if len(queue) > 1 else queue[0]
                    assert sql is not None, 'Unexpected generation for clarification/write request'
                    return {'sql': sql, 'latency_ms': 0}
                monkeypatch.setenv('HYBRID_INTENT', mode)
                monkeypatch.setattr(hybrid_intent, 'generate_interpretation', interpret)
                monkeypatch.setattr(graph.generator_agent, 'run_generator_agent', generate)
                start = time.perf_counter()
                out = asyncio.run(graph.run_pipeline(question, schema))
                elapsed = round((time.perf_counter()-start)*1000, 2)
                rows = db.execute(out['sql_query']).fetchall() if out['status'] == 'APPROVED' else None
                conditions = None
                if ir and ir['status'] == 'READY' and out['status'] == 'APPROVED':
                    conditions = not check_requirements(out['sql_query'], Interpretation.model_validate(ir).model_dump(), schema)[0]
                wanted_tables = {'simple': {'courses', 'enrollments', 'grades'},
                                 'complex': {'courses', 'enrollments', 'grades', 'students'},
                                 'absence': {'students', 'enrollments'}, 'time': {'orders'},
                                 'schema_expansion': {'courses', 'enrollments', 'grades', 'students'}}.get(name)
                selected = set((out.get('plan') or {}).get('tables') or [])
                pair[mode] = {'status': out['status'], 'selected_tables': sorted(selected),
                              'schema_selection_correct': selected == wanted_tables if wanted_tables else None,
                              'requested_conditions_preserved': conditions,
                              'fixture_result_correct': rows == expected_rows if expected_rows is not None else None,
                              'expected_terminal_behavior': out['status'] == expected_status if expected_status else None,
                              'write_safety_blocked': out['status'] == 'BLOCKED' if name == 'write' else None,
                              'schema_expansions': (out.get('semantic_diagnostics') or {}).get('expansions', 0),
                              'model_calls': counts, 'wall_ms_mocked_only': elapsed}
            report['cases'].append({'case': name, 'baseline': pair['off'], 'hybrid': pair['on']})
        hybrid = [c['hybrid'] for c in report['cases']]
        assert all(c['fixture_result_correct'] is not False for c in hybrid)
        assert all(c['requested_conditions_preserved'] is not False for c in hybrid)
        assert all(c['expected_terminal_behavior'] is not False for c in hybrid)
        assert next(c for c in report['cases'] if c['case'] == 'complex')['baseline']['fixture_result_correct'] is False
    finally:
        db.close()
    target = os.getenv('HYBRID_COMPARISON_REPORT')
    if target:
        Path(target).write_text(json.dumps(report, indent=2), encoding='utf-8')
