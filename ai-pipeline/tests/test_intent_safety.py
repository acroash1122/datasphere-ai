import asyncio

import pytest

from graph import run_pipeline
from intent_safety import write_request_reason


@pytest.mark.parametrize('question', [
    'delete all cancelled orders', 'Please drop the customers table',
    'Can you please remove orders older than 2020?', 'TRUNCATE orders',
    'insert a new customer', 'update products set price = 0',
    'alter table orders drop column total', 'grant all privileges to demo',
    'revoke select on orders from demo', 'create table copied_orders as select * from orders',
    'Execute SQL DELETE FROM orders',
])
def test_explicit_write_requests_block_before_the_model(question, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError('a write request must not reach schema linking or inference')

    monkeypatch.setattr('graph.link_schema', forbidden)
    monkeypatch.setattr('graph.generator_agent.run_generator_agent', forbidden)
    out = asyncio.run(run_pipeline(question, {}))
    assert out['status'] == 'BLOCKED'
    assert out['validation']['status'] == 'BLOCKED'
    assert out['attempts'] == []
    assert out['external_calls'] == 0
    assert [stage['stage'] for stage in out['stages']] == ['INTENT', 'BLOCKED']


@pytest.mark.parametrize('question', [
    'Show deleted orders', 'How many customers were removed last month?',
    "Count orders with status 'delete'", 'Show the drop in revenue',
    'Which users have updated their accounts?', 'Update me on revenue',
    'Create a chart of monthly revenue', 'Show insert and update counts',
])
def test_analytical_questions_are_not_write_requests(question):
    assert write_request_reason(question) is None
