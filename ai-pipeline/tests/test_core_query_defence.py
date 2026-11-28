"""CORE-01: real rule/link/plan/validation/correction, fake Qwen, synthetic SQLite.

Times are local orchestration regression measurements, not model benchmarks.
"""
import asyncio
import json
import os
from pathlib import Path
import sqlite3
from time import perf_counter

from agents import generator_agent
import graph
import llm_fallback


SCHEMA = {'tables': [
    {'name': 'customers', 'columns': [
        {'name': 'id', 'type': 'integer', 'is_primary_key': True},
        {'name': 'city', 'type': 'text'},
    ]},
    {'name': 'orders', 'columns': [
        {'name': 'id', 'type': 'integer', 'is_primary_key': True},
        {'name': 'customer_id', 'type': 'integer', 'is_foreign_key': True,
         'references_table': 'customers', 'references_column': 'id'},
        {'name': 'total', 'type': 'numeric'},
    ]},
]}
GOOD = ('SELECT c.city, SUM(o.total) AS revenue FROM orders o '
        'JOIN customers c ON c.id = o.customer_id GROUP BY c.city ORDER BY c.city')
BAD = GOOD.replace('o.total', 'o.amount')


def test_core_01_schema_to_corrected_sql_preserves_answers_within_local_budget(monkeypatch, tmp_path):
    """Five different datasets must produce correct aggregates after one correction."""
    monkeypatch.setenv('HYBRID_INTENT', 'off')
    monkeypatch.setenv('LLM_FALLBACK', 'off')
    monkeypatch.setattr(llm_fallback, '_call_openai', lambda *_: (_ for _ in ()).throw(
        AssertionError('External inference is forbidden in CORE-01')))
    budget_ms = 5000
    timings = []
    for sample in range(5):
        calls = []

        def fake_qwen(question, schema, correction=None):
            calls.append({'schema': schema, 'correction': correction})
            sql = BAD if len(calls) == 1 else GOOD
            return {'sql': sql, 'latency_ms': 0, 'raw': sql}

        monkeypatch.setattr(generator_agent, 'generate_sql', fake_qwen)
        started = perf_counter()
        result = asyncio.run(graph.run_pipeline('total revenue by city', SCHEMA))
        elapsed_ms = (perf_counter() - started) * 1000
        assert result['status'] == 'APPROVED', result
        assert len(calls) == 2
        assert [a['status'] for a in result['attempts']] == ['FIXABLE', 'APPROVED']
        assert calls[1]['correction']['previous_sql'] == BAD
        assert any('amount' in error for error in calls[1]['correction']['errors'])
        assert set(result['plan']['tables']) == {'customers', 'orders'}
        assert result['external_calls'] == 0
        assert result['validation']['status'] == 'APPROVED'

        # Independent expected answer: calculate it in Python from fixture rows.
        customers = [(1, 'Lahore'), (2, 'Karachi'), (3, 'Lahore')]
        orders = [(1, 1, 10 + sample), (2, 2, 7), (3, 3, 20), (4, 1, 0)]
        cities = dict(customers)
        expected = {}
        for _, customer, amount in orders:
            expected[cities[customer]] = expected.get(cities[customer], 0) + amount
        with sqlite3.connect(':memory:') as db:
            db.executescript('CREATE TABLE customers(id INTEGER PRIMARY KEY, city TEXT); '
                             'CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER, total NUMERIC);')
            db.executemany('INSERT INTO customers VALUES (?,?)', customers)
            db.executemany('INSERT INTO orders VALUES (?,?,?)', orders)
            db.execute('PRAGMA query_only=ON')
            actual = db.execute(result['sql_query']).fetchall()
        assert actual == sorted(expected.items())
        timings.append(round(elapsed_ms, 3))

    output = Path(os.getenv('DATASPHERE_EVIDENCE_DIR') or tmp_path)
    report = {
        'test_id': 'CORE-01', 'samples': len(timings), 'elapsed_ms': timings,
        'per_sample_budget_ms': budget_ms, 'max_ms': max(timings),
        'median_ms': sorted(timings)[2],
        'boundary': 'Real rule linker/planner/graph/validator/correction and SQLite; Qwen mocked; external inference off',
        'scope': 'Small-fixture local regression budget, not Qwen inference performance or a load benchmark',
    }
    (output / 'core-01-timings.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    assert max(timings) < budget_ms, report
