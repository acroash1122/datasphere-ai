"""
Tests for the NL2SQL.ipynb integration: the raw "Rules" prompt style and the
WHERE→HAVING repair (refine_sql). The real model is never loaded.
"""
import pytest

import nl2sql_service
from nl2sql_service import build_notebook_prompt, ddl_multiline, generate_sql, prompt_style
from sql_repair import repair_sql
from validator import validate_sql
from tests.test_nl2sql_service import SCHEMA, FakeModel, FakeTokenizer

DEMO = {
    "customers":   {"id": "integer", "name": "text", "city": "text", "region": "text"},
    "orders":      {"id": "integer", "customer_id": "integer", "order_date": "date",
                    "status": "text", "total": "numeric"},
}


@pytest.fixture
def notebook_llm(monkeypatch):
    monkeypatch.delenv("PROMPT_STYLE", raising=False)

    def _install(completion):
        tok, mdl = FakeTokenizer(completion), FakeModel()
        monkeypatch.setattr(nl2sql_service, "load_model", lambda: (tok, mdl))
        return tok, mdl
    return _install


# ── Prompt ────────────────────────────────────────────────────────────────────

def test_notebook_is_the_default_style(monkeypatch):
    monkeypatch.delenv("PROMPT_STYLE", raising=False)
    assert prompt_style() == "notebook"
    monkeypatch.setenv("PROMPT_STYLE", "CHAT")
    assert prompt_style() == "chat"
    monkeypatch.setenv("PROMPT_STYLE", "bogus")
    assert prompt_style() == "notebook"


def test_prompt_matches_notebook_layout():
    prompt = build_notebook_prompt("Show total sales by region.", SCHEMA)
    assert prompt.startswith("\nYou are DataSphere Text-to-SQL model.\nGenerate only one PostgreSQL SELECT query.\n")
    assert "Rules:\n- Use only tables and columns from the schema.\n" in prompt
    assert '- If the question contains "by <column>", use GROUP BY that column.\n' in prompt
    assert "\nQuestion: Show total sales by region.\n\nSchema:\nCREATE TABLE customers (\n  id integer PRIMARY KEY,\n" in prompt
    assert prompt.endswith(");\n\nSQL:\n")


def test_multiline_ddl_keeps_parenthesised_types_whole():
    ddl = "CREATE TABLE p (id integer PRIMARY KEY, price numeric(10, 2), name text);"
    assert ddl_multiline(ddl) == "CREATE TABLE p (\n  id integer PRIMARY KEY,\n  price numeric(10, 2),\n  name text\n);"


def test_correction_goes_before_sql_marker():
    prompt = build_notebook_prompt("names", SCHEMA, {"previous_sql": "SELECT nme FROM customers",
                                                     "errors": ["Unknown column 'nme'"]})
    assert prompt.endswith("\nPrevious SQL: SELECT nme FROM customers\n"
                           "It failed validation: Unknown column 'nme'\n"
                           "Write a corrected query.\n\nSQL:\n")


def test_generate_uses_raw_prompt_not_chat_template(notebook_llm):
    tok, _ = notebook_llm("SELECT city FROM customers")
    result = generate_sql("list cities", SCHEMA)
    assert tok.template_calls == []
    assert tok.encode_calls[0]["text"] == build_notebook_prompt("list cities", SCHEMA)
    assert result["prompt_style"] == "notebook"
    assert result["sql"] == "SELECT city FROM customers"


def test_generate_cuts_imagined_next_example(notebook_llm):
    notebook_llm("SELECT count(*) FROM orders\n\nQuestion: How many customers?\nSchema:\nCREATE TABLE x (a int);")
    assert generate_sql("how many orders", SCHEMA)["sql"] == "SELECT count(*) FROM orders"


def test_generate_applies_notebook_repair(notebook_llm):
    # Notebook cell 28 raw output
    notebook_llm("SELECT T1.name FROM customers AS T1 JOIN orders AS T2 ON T1.customer_id = T2.customer_id "
                 "WHERE sum(T2.total_amount) > 500 GROUP BY T1.name ORDER BY sum(T2.total_amount) DESC LIMIT 3;")
    result = generate_sql("customers who spent more than 500", SCHEMA)
    assert "HAVING SUM(T2.total_amount) > 500" in result["sql"]
    assert "WHERE" not in result["sql"]
    assert result["repairs"] == ["moved SUM(T2.total_amount) > 500 from WHERE to HAVING"]


def test_stacked_destructive_output_is_not_repaired(notebook_llm):
    notebook_llm("SELECT city FROM customers WHERE sum(total) > 5; DROP TABLE orders")
    result = generate_sql("x", SCHEMA)
    assert "DROP TABLE orders" in result["sql"]
    assert result["repairs"] == []


# ── Repair ────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("sql, expected_fragments, repairs", [
    # aggregate filter mixed with a normal filter: only the aggregate moves
    ("SELECT c.city, sum(o.total) FROM orders o JOIN customers c ON c.id = o.customer_id "
     "WHERE o.status = 'completed' AND sum(o.total) > 1000 GROUP BY c.city",
     ["WHERE o.status = 'completed'", "HAVING SUM(o.total) > 1000"], 1),
    # missing GROUP BY is inferred from the non-aggregate select column (alias unwrapped)
    ("SELECT region AS r, count(*) FROM customers WHERE count(*) > 10",
     ["GROUP BY region", "HAVING COUNT(*) > 10"], 2),
    # existing HAVING is kept and combined
    ("SELECT city FROM customers WHERE max(id) > 3 GROUP BY city HAVING count(*) > 1",
     ["HAVING COUNT(*) > 1 AND MAX(id) > 3"], 1),
])
def test_repair_moves_aggregates(sql, expected_fragments, repairs):
    fixed, notes = repair_sql(sql)
    for fragment in expected_fragments:
        assert fragment in fixed
    assert len(notes) == repairs


@pytest.mark.parametrize("sql", [
    "SELECT city FROM customers",
    "SELECT * FROM orders WHERE total > (SELECT avg(total) FROM orders)",   # legal sub-query aggregate
    "SELECT city, count(*) FROM customers GROUP BY city HAVING count(*) > 2",
    "",
])
def test_repair_leaves_valid_sql_untouched(sql):
    assert repair_sql(sql) == (sql, [])


def test_repair_without_group_columns_uses_plain_having():
    fixed, notes = repair_sql("SELECT sum(total) FROM orders WHERE sum(total) > 10")
    assert "GROUP BY" not in fixed and "HAVING SUM(total) > 10" in fixed
    assert len(notes) == 1


def test_regex_fallback_for_unparseable_sql():
    fixed, notes = repair_sql("SELECT a, sum(b) FROM t WHERE sum(b) > 5 GROUP BY a ORDER BY ((")
    assert "HAVING sum(b) > 5" in fixed and notes


def test_repaired_sql_passes_the_validator():
    fixed, _ = repair_sql("SELECT c.city, sum(o.total) AS revenue FROM orders o JOIN customers c "
                          "ON c.id = o.customer_id WHERE sum(o.total) > 100")
    assert validate_sql(fixed, DEMO)["status"] == "APPROVED"
