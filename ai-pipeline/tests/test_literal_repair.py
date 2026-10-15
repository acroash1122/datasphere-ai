"""
Schema-aware literal repairs in sql_repair.py. The cases are the model outputs that
FAILED after 3 attempts (or returned 0 rows) on pg_test with checkpoint-875.
"""
import pytest

from sql_repair import repair_literals, repair_sql
from validator import validate_sql

SCHEMA = {"tables": [
    {"name": "customers", "columns": [
        {"name": "id", "type": "integer"}, {"name": "name", "type": "text"},
        {"name": "region", "type": "text"}, {"name": "created_at", "type": "timestamp with time zone"}]},
    {"name": "orders", "columns": [
        {"name": "id", "type": "integer"}, {"name": "customer_id", "type": "integer"},
        {"name": "order_date", "type": "date"}, {"name": "status", "type": "character varying"},
        {"name": "total", "type": "numeric"}]},
]}


@pytest.mark.parametrize("sql, expected", [
    # pg_013: double-quoted value
    ('SELECT sum(total) FROM orders WHERE status  =  "completed"',
     "SELECT SUM(total) FROM orders WHERE status = 'completed'"),
    # pg_050: double quotes + LIKE on a timestamp
    ("SELECT * FROM customers WHERE region = 'west' AND created_at LIKE \"2024%\"",
     "SELECT * FROM customers WHERE region = 'west' AND CAST(created_at AS TEXT) LIKE '2024%'"),
    # pg_045: value case
    ("SELECT COUNT(*) FROM orders WHERE status = 'Cancelled'",
     "SELECT COUNT(*) FROM orders WHERE LOWER(status) = 'cancelled'"),
    # aliases + IN
    ("SELECT COUNT(*) FROM orders AS T1 WHERE T1.status IN (\"Pending\", 'shipped')",
     "SELECT COUNT(*) FROM orders AS T1 WHERE LOWER(T1.status) IN ('pending', 'shipped')"),
])
def test_model_mistakes_are_repaired_and_then_approved(sql, expected):
    fixed, repairs = repair_sql(sql, SCHEMA)
    assert fixed == expected
    assert repairs
    assert validate_sql(fixed, SCHEMA)["status"] == "APPROVED"


@pytest.mark.parametrize("sql", [
    "SELECT * FROM orders WHERE total > 100",
    "SELECT status FROM orders WHERE status = 'completed'",           # already lower case
    'SELECT status AS s FROM orders ORDER BY "s"',                     # quoted alias stays an identifier
    'SELECT "status" FROM orders WHERE "status" = \'shipped\'',        # quoted real column stays
    "SELECT * FROM orders WHERE total = 'Abc'",                        # numeric column: not a text match
    "SELECT * FROM orders WHERE order_date >= DATE '2025-01-01'",
])
def test_valid_sql_is_untouched(sql):
    assert repair_sql(sql, SCHEMA) == (sql, [])


def test_without_schema_only_the_notebook_repair_runs():
    sql = 'SELECT sum(total) FROM orders WHERE status = "completed"'
    assert repair_sql(sql) == (sql, [])


def test_unknown_or_unparseable_sql_is_left_for_the_validator():
    assert repair_literals("SELECT * FROM (( broken", SCHEMA) == ("SELECT * FROM (( broken", [])
    sql = 'SELECT * FROM refunds WHERE reason = "Damaged"'               # table not in schema
    assert repair_literals(sql, SCHEMA) == (sql, [])
