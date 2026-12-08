import asyncio

import pytest
import sqlglot
from sqlglot import exp

from sql_repair import repair_time_grain
from validator import validate_sql


SCHEMA = {'orders': {'id': 'integer', 'total': 'numeric', 'order_date': 'date', 'status': 'text'}}
INTENT = {'time_grain': 'month', 'time_column': 'orders.order_date'}


@pytest.mark.parametrize('measure', ['SUM(total)', 'COUNT(*)'])
def test_missing_monthly_bucket_retains_the_measure_and_year_filter(measure):
    sql = f"SELECT {measure} AS value FROM orders WHERE EXTRACT(YEAR FROM order_date) = 2025"
    fixed, repairs = repair_time_grain(sql, INTENT, SCHEMA)
    assert repairs and 'DATE_TRUNC' in fixed
    assert validate_sql(fixed, SCHEMA)['status'] == 'APPROVED'
    tree = sqlglot.parse_one(fixed, read='postgres')
    assert len(tree.expressions) == 2
    assert tree.expressions[1].sql(dialect='postgres') == f'{measure} AS value'
    assert '2025' in tree.args['where'].sql()
    assert tree.args['group'] and tree.args['order']


def test_existing_category_grouping_and_table_alias_are_preserved():
    sql = 'SELECT o.status, SUM(o.total) FROM orders o GROUP BY o.status'
    fixed, repairs = repair_time_grain(sql, INTENT, SCHEMA)
    assert repairs and '"o"."order_date"' in fixed
    tree = sqlglot.parse_one(fixed, read='postgres')
    assert len(tree.args['group'].expressions) == 2
    assert validate_sql(fixed, SCHEMA)['status'] == 'APPROVED'


@pytest.mark.parametrize('sql', [
    "SELECT DATE_TRUNC('month', order_date), SUM(total) FROM orders GROUP BY 1 ORDER BY 1",
    'SELECT order_date, SUM(total) FROM orders GROUP BY order_date',
    'SELECT SUM(total) FROM orders; DELETE FROM orders',
    'DELETE FROM orders',
    'SELECT SUM(missing) FROM orders',
    'SELECT SUM(total), (SELECT COUNT(*) FROM orders) FROM orders',
    'SELECT status, SUM(total) FROM orders GROUP BY 1',
    'SELECT SUM(total) FROM orders ORDER BY 1',
    'SELECT * FROM orders',
])
def test_complex_existing_or_unsafe_queries_are_left_unchanged(sql):
    assert repair_time_grain(sql, INTENT, SCHEMA) == (sql, [])


def test_graph_reports_the_planner_repair_and_validates_it(monkeypatch):
    from graph import run_pipeline

    async def generate(*args):
        return {'sql': "SELECT SUM(total) FROM orders WHERE EXTRACT(YEAR FROM order_date) = 2025",
                'latency_ms': 0, 'repairs': []}
    monkeypatch.setattr('graph.generator_agent.run_generator_agent', generate)
    cached_schema = {'tables': [{'name': 'orders', 'columns': [
        {'name': name, 'type': dtype} for name, dtype in SCHEMA['orders'].items()]}]}
    out = asyncio.run(run_pipeline('monthly revenue in 2025', cached_schema))
    assert out['status'] == 'APPROVED'
    assert out['intent']['time_grain'] == 'month'
    assert len(out['attempts']) == 1
    assert 'DATE_TRUNC' in out['sql_query']
    assert any('missing month grouping' in line for line in out['reasoning_trace'])


@pytest.mark.parametrize('projection', [
    "TO_CHAR(order_date, 'MM')",
    "TO_CHAR(order_date, 'YYYY-MM')",
    "EXTRACT(MONTH FROM order_date)",
    "DATE_TRUNC('month', order_date)",
])
def test_simple_monthly_count_uses_full_month_and_chronological_order(projection):
    sql = f"SELECT {projection} AS month, COUNT(*) FROM orders GROUP BY 1"
    fixed, repairs = repair_time_grain(sql, INTENT, SCHEMA)
    assert repairs
    assert validate_sql(fixed, SCHEMA)['status'] == 'APPROVED'
    tree = sqlglot.parse_one(fixed, read='postgres')
    month = tree.expressions[0].unalias()
    assert isinstance(month, exp.TimestampTrunc)
    assert tree.args['group'].expressions == [month]
    order, = tree.args['order'].expressions
    assert order.this == month and not order.args.get('desc')


def test_ordered_month_text_becomes_a_typed_date_bucket():
    sql = (
        "SELECT TO_CHAR(order_date, 'YYYY-MM') AS month, COUNT(*) "
        "FROM orders GROUP BY month ORDER BY month ASC"
    )
    fixed, repairs = repair_time_grain(sql, INTENT, SCHEMA)
    assert repairs
    assert validate_sql(fixed, SCHEMA)['status'] == 'APPROVED'
    tree = sqlglot.parse_one(fixed, read='postgres')
    assert isinstance(tree.expressions[0].unalias(), exp.TimestampTrunc)
    assert not tree.args['order'].expressions[0].args.get('desc')
