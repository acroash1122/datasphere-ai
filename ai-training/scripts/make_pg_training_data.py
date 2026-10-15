"""
PostgreSQL training data for the retrain (plan step 2.6). Writes data/processed/pg_train.jsonl.

Part A  Spider -> PostgreSQL transpile
        Every train_v2 / valid_v2 target (SQLite) is re-written for PostgreSQL with sqlglot
        (read='sqlite', write='postgres') plus three clean-ups so the targets look like
        hand-written PostgreSQL rather than sqlglot's literal translation:
          - "double-quoted" values that are not schema identifiers become 'string literals'
            (SQLite accepts "completed" as a string; PostgreSQL reads it as a column -- one
            of the real failures of checkpoint-875)
          - no explicit NULLS FIRST/LAST (sqlglot adds them to keep SQLite's NULL order)
          - no NULLIF(b, 0) around divisors (integer division semantics are kept);
            x NOT IN / IS NOT NULL / NOT BETWEEN instead of NOT x IN
        A record is kept only when the result parses as PostgreSQL and
        ai-pipeline/validator.validate_sql(sql, schema) APPROVES it, with the schema
        {table: {column: type}} built from the DDL in that record's own user message.
        Records keep split=train / split=valid of their source file (train_lora.py uses the
        valid ones only for evaluation, never for training).

Part B  PostgreSQL-specific template examples (~300)
        Templates x parameters on the demo schema (customers, products, orders, order_items)
        and on two invented schemas (hr_company, saas_billing) so the model does not
        memorise one schema. They target the weaknesses seen in the real evaluation
        (reports/pipeline_checkpoint-875_chat_pg_v2.json):
          monthly / quarterly / yearly grouping (date_trunc, EXTRACT), lower-case status
          literals copied from the real data, top-N answers that return label + metric,
          ILIKE, ::numeric casts, INTERVAL, FILTER, CTEs, window functions.
        Checks for every gold:
          - parses as PostgreSQL and validate_sql APPROVES it against the prompt's schema
          - demo schema: executed on datasphere_demo in a READ ONLY transaction, must return rows
          - invented schemas: executed in a READ ONLY transaction against typed, empty CTE
            stand-ins of their tables (PostgreSQL type-checks it; no table is created)
          - question is not an exact or near duplicate (rapidfuzz ratio >= 90) of any
            pg_test.jsonl question, and its gold is not identical to a pg_test gold
        The prompt schema is the backend's cached schema rendered by
        ai-pipeline/utils/schema_formatter.format_schema_as_ddl (types as information_schema
        reports them), either the full schema or -- like the live schema linker -- only the
        tables the query uses. ~10% of template examples are marked split=valid.

Prompt format (system prompt + 'Question: ...\\nSchema:\\n<DDL>') is byte-identical to
prepare_spider.py, checked at start-up.

Usage (paths resolve against this file, any CWD works; run split_validation.py first):
  python make_pg_training_data.py
  python make_pg_training_data.py --pg-dsn "host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro"
Env: EVAL_PG_DSN (default host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro)
"""

import argparse
import hashlib
import itertools
import json
import logging
import os
import random
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

import sqlglot
from sqlglot import exp
from sqlglot.dialects.postgres import Postgres

SCRIPT_DIR    = Path(__file__).resolve().parent
TRAINING_DIR  = SCRIPT_DIR.parent
REPO_DIR      = TRAINING_DIR.parent
PIPELINE_DIR  = REPO_DIR / "ai-pipeline"
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"

for _p in (str(SCRIPT_DIR), str(PIPELINE_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from evaluate_model import normalise_sql, schema_map_from_ddl   # noqa: E402
from utils.schema_formatter import format_schema_as_ddl        # noqa: E402
from validator import validate_sql                              # noqa: E402

logging.getLogger("sqlglot").setLevel(logging.ERROR)

DEFAULT_PG_DSN = "host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro"
NEAR_DUP_RATIO = 90

SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)


def check_prompt_parity():
    """SYSTEM_PROMPT must equal prepare_spider.py's (read as text: that script mkdirs on import)."""
    text = (SCRIPT_DIR / "prepare_spider.py").read_text(encoding="utf-8")
    match = re.search(r"SYSTEM_PROMPT = \((.*?)\)\n", text, re.DOTALL)
    theirs = "".join(re.findall(r'"((?:[^"\\]|\\.)*)"', match.group(1))) if match else None
    if theirs != SYSTEM_PROMPT:
        raise SystemExit("SYSTEM_PROMPT differs from prepare_spider.py -- refusing to write data")


def build_messages(question: str, schema_ddl: str, sql: str) -> list:
    return [
        {"role": "system",    "content": SYSTEM_PROMPT},
        {"role": "user",      "content": f"Question: {question}\nSchema:\n{schema_ddl}"},
        {"role": "assistant", "content": sql},
    ]


def read_jsonl(path: Path) -> list:
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


_USER_RE = re.compile(r"^Question: (.*?)\nSchema:\n(.*)$", re.DOTALL)


def split_user(record: dict) -> tuple:
    user = next(m["content"] for m in record["messages"] if m["role"] == "user")
    match = _USER_RE.match(user)
    return (match.group(1), match.group(2)) if match else ("", "")


def assistant_of(record: dict) -> str:
    return next(m["content"] for m in record["messages"] if m["role"] == "assistant")


def is_approved(sql: str, schema_ddl: str) -> tuple:
    """(approved?, first error) -- validator verdict against the prompt's own schema."""
    try:
        result = validate_sql(sql, schema_map_from_ddl(schema_ddl))
    except Exception as e:                              # noqa: BLE001
        return False, f"validator crashed: {type(e).__name__}"
    if result.get("status") == "APPROVED":
        return True, None
    return False, f"{result.get('status')}: {(result.get('errors') or ['?'])[0]}"


# ══ Part A: SQLite -> PostgreSQL transpile ══════════════════════════════════════

class _CleanPostgres(Postgres):
    """PostgreSQL output written the way a person would: x NOT IN (...), x IS NOT NULL."""

    class Generator(Postgres.Generator):
        def not_sql(self, expression):
            inner = expression.this
            if isinstance(inner, (exp.In, exp.Is, exp.Between)):
                left = self.sql(inner, "this")
                rendered = self.sql(inner)
                for word in ("IN", "IS", "BETWEEN"):
                    head = f"{left} {word} "
                    if rendered.startswith(head):
                        if word == "IS":
                            return f"{left} IS NOT {rendered[len(head):]}"
                        return f"{left} NOT {word} {rendered[len(head):]}"
            return super().not_sql(expression)


def _schema_identifiers(schema_ddl: str) -> set:
    names = set()
    for table, cols in schema_map_from_ddl(schema_ddl).items():
        names.add(table.lower())
        names.update(c.lower() for c in cols)
    return names


def transpile_sqlite_to_pg(sql: str, schema_ddl: str) -> tuple:
    """Returns (pg_sql | None, reason, stats). reason is None on success."""
    stats = Counter()
    try:
        statements = [s for s in sqlglot.parse(sql, read="sqlite") if s is not None]
    except Exception as e:                              # noqa: BLE001
        return None, f"sqlite parse error: {type(e).__name__}", stats
    if len(statements) != 1:
        return None, f"{len(statements)} statements", stats
    tree = statements[0]

    idents = _schema_identifiers(schema_ddl)
    aliases = {a.name.lower() for a in tree.find_all(exp.TableAlias) if a.name}
    aliases |= {a.alias.lower() for a in tree.find_all(exp.Alias) if a.alias}
    for col in list(tree.find_all(exp.Column)):
        ident = col.this
        if (isinstance(ident, exp.Identifier) and ident.quoted and not col.table
                and ident.name.lower() not in idents and ident.name.lower() not in aliases):
            col.replace(exp.Literal.string(ident.name))
            stats["double_quoted_string_fixed"] += 1
    for ordered in tree.find_all(exp.Ordered):
        ordered.set("nulls_first", bool(ordered.args.get("desc")))   # PostgreSQL's default
    for div in tree.find_all(exp.Div):
        div.set("safe", None)

    try:
        pg_sql = tree.sql(dialect=_CleanPostgres)
        reparsed = [s for s in sqlglot.parse(pg_sql, read="postgres") if s is not None]
    except Exception as e:                              # noqa: BLE001
        return None, f"postgres render/parse error: {type(e).__name__}", stats
    if len(reparsed) != 1 or isinstance(reparsed[0], exp.Command):
        return None, "postgres re-parse failed", stats
    ok, error = is_approved(pg_sql, schema_ddl)
    if not ok:
        return None, error, stats
    return pg_sql, None, stats


def _loose(sql: str) -> str:
    return re.sub(r"\s+", " ", sql.strip().rstrip(";")).lower()


def transpile_records(records: list, split: str) -> tuple:
    out, reasons, stats = [], Counter(), Counter()
    for rec in records:
        question, ddl = split_user(rec)
        orig = assistant_of(rec)
        pg_sql, reason, st = transpile_sqlite_to_pg(orig, ddl)
        stats.update(st)
        if pg_sql is None:
            reasons[re.sub(r"'[^']*'|\"[^\"]*\"", "<x>", reason)[:70]] += 1
            continue
        changed = _loose(pg_sql) != _loose(orig)
        stats["changed"] += changed
        msgs = [dict(m) for m in rec["messages"]]
        msgs[-1] = {"role": "assistant", "content": pg_sql}
        out.append({
            "id":       f"tx_{rec['id']}",
            "orig_id":  rec["id"],
            "source":   "spider_transpiled",
            "split":    split,
            "db_id":    rec.get("db_id"),
            "question": question,
            "changed":  changed,
            "messages": msgs,
        })
    return out, reasons, stats


# ══ Part B: PostgreSQL template examples ════════════════════════════════════════

def _col(name, type_, pk=False, nullable=False, ref=None):
    ref_table, ref_column = ref if ref else (None, None)
    return {"name": name, "type": type_, "nullable": nullable and not pk, "is_primary_key": pk,
            "is_foreign_key": ref is not None, "references_table": ref_table,
            "references_column": ref_column}


# Invented schemas in the backend's cached shape; tables sorted by name and types spelled
# the way information_schema.columns.data_type reports them, exactly like a live DB.
HR_SCHEMA = {"tables": [
    {"name": "departments", "columns": [
        _col("id", "integer", pk=True), _col("name", "text"), _col("location", "text"),
        _col("budget", "numeric")]},
    {"name": "employees", "columns": [
        _col("id", "integer", pk=True), _col("first_name", "text"), _col("last_name", "text"),
        _col("email", "character varying"),
        _col("department_id", "integer", ref=("departments", "id")),
        _col("manager_id", "integer", nullable=True, ref=("employees", "id")),
        _col("job_title", "text"), _col("hire_date", "date"), _col("salary", "numeric"),
        _col("status", "text"), _col("is_remote", "boolean")]},
    {"name": "leave_requests", "columns": [
        _col("id", "integer", pk=True), _col("employee_id", "integer", ref=("employees", "id")),
        _col("leave_type", "text"), _col("start_date", "date"), _col("end_date", "date"),
        _col("approved", "boolean")]},
    {"name": "salary_payments", "columns": [
        _col("id", "integer", pk=True), _col("employee_id", "integer", ref=("employees", "id")),
        _col("paid_on", "date"), _col("amount", "numeric")]},
]}

SAAS_SCHEMA = {"tables": [
    {"name": "accounts", "columns": [
        _col("id", "integer", pk=True), _col("company_name", "text"), _col("country", "text"),
        _col("industry", "text"), _col("plan", "text"),
        _col("signed_up_at", "timestamp with time zone")]},
    {"name": "invoices", "columns": [
        _col("id", "integer", pk=True), _col("account_id", "integer", ref=("accounts", "id")),
        _col("issued_on", "date"), _col("due_on", "date"), _col("amount", "numeric"),
        _col("status", "text")]},
    {"name": "support_tickets", "columns": [
        _col("id", "integer", pk=True), _col("account_id", "integer", ref=("accounts", "id")),
        _col("opened_at", "timestamp with time zone"),
        _col("closed_at", "timestamp with time zone", nullable=True),
        _col("priority", "text"), _col("status", "text")]},
    {"name": "usage_events", "columns": [
        _col("id", "bigint", pk=True), _col("account_id", "integer", ref=("accounts", "id")),
        _col("event_type", "text"), _col("occurred_at", "timestamp with time zone"),
        _col("quantity", "integer")]},
]}

DB_IDS = {"demo": "datasphere_demo", "hr": "hr_company", "saas": "saas_billing"}

MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]
STATUS_PHRASE = {"completed": "completed", "cancelled": "cancelled", "shipped": "shipped",
                 "pending": "still pending"}


def _ident(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", value.lower()).strip("_")


def _years(*years):
    return [{"y": y, "y1": y + 1} for y in years]


def _product(**lists):
    keys = list(lists)
    out = []
    for combo in itertools.product(*(lists[k] for k in keys)):
        params = {}
        for k, v in zip(keys, combo):
            params.update(v if isinstance(v, dict) else {k: v})
        out.append(params)
    return out


def _status_params(statuses):
    return [{"status": s, "status_col": _ident(s), "Status": s.title(),
             "status_phrase": STATUS_PHRASE.get(s, s)} for s in statuses]


def T(tid, schema, category, questions, sql, params=None, cap=None):
    return {"tid": tid, "schema": schema, "category": category, "questions": questions,
            "sql": " ".join(sql.split()), "params": params or [{}], "cap": cap}


def demo_templates(v: dict) -> list:
    """v: live values from datasphere_demo (statuses, regions, categories, cities)."""
    yrs = _years(2024, 2025)
    st = _status_params(v["statuses"])
    regions = [{"region": r, "region_col": _ident(r)} for r in v["regions"]]
    cats = [{"category": c, "category_col": _ident(c)} for c in v["categories"]]
    cities = [{"city": c} for c in v["cities"][:6]]
    ns = [{"n": n} for n in (3, 5, 10)]
    months = [{"y": y, "m": m, "month_name": MONTHS[m - 1],
               "start": f"{y}-{m:02d}-01",
               "end": f"{y + (m == 12)}-{(m % 12) + 1:02d}-01"}
              for y, m in ((2024, 3), (2024, 8), (2024, 11), (2025, 2), (2025, 6), (2025, 9))]
    yr = "order_date >= DATE '{y}-01-01' AND order_date < DATE '{y1}-01-01'"
    oyr = "o.order_date >= DATE '{y}-01-01' AND o.order_date < DATE '{y1}-01-01'"
    rev = "SUM(oi.quantity * oi.unit_price)"
    return [
        # ── monthly / quarterly / yearly grouping ──
        T("d_month_rev", "demo", "time",
          ["What was the revenue for each month of {y}?", "Break down {y} revenue month by month.",
           "Give me the revenue per month for {y}."],
          f"SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue FROM orders "
          f"WHERE {yr} GROUP BY 1 ORDER BY 1", yrs),
        T("d_month_rev_status", "demo", "time",
          ["What was the monthly revenue from {status} orders in {y}?",
           "Show revenue from {status} orders for every month of {y}.",
           "Month by month, how much did {Status} orders bring in during {y}?"],
          f"SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue FROM orders "
          f"WHERE status = '{{status}}' AND {yr} GROUP BY 1 ORDER BY 1", _product(s=st, y=yrs)),
        T("d_month_count_status", "demo", "time",
          ["How many {status} orders were there in each month of {y}?",
           "Count the {status} orders per month in {y}.",
           "Give a monthly count of {Status} orders for {y}."],
          f"SELECT date_trunc('month', order_date)::date AS month, COUNT(*) AS {{status_col}}_orders "
          f"FROM orders WHERE status = '{{status}}' AND {yr} GROUP BY 1 ORDER BY 1", _product(s=st, y=yrs)),
        T("d_month_avg", "demo", "time",
          ["What was the average order value per month in {y}?",
           "Show the average order total for each month of {y}."],
          f"SELECT date_trunc('month', order_date)::date AS month, AVG(total) AS average_order_value "
          f"FROM orders WHERE {yr} GROUP BY 1 ORDER BY 1", yrs),
        T("d_month_signups", "demo", "time",
          ["How many customers joined in each month of {y}?", "Show monthly customer sign-ups for {y}."],
          "SELECT date_trunc('month', created_at)::date AS month, COUNT(*) AS new_customers FROM customers "
          "WHERE created_at >= TIMESTAMPTZ '{y}-01-01' AND created_at < TIMESTAMPTZ '{y1}-01-01' "
          "GROUP BY 1 ORDER BY 1", _years(2023, 2024, 2025)),
        T("d_month_region", "demo", "time",
          ["Show the monthly revenue for the {region} region in {y}.",
           "How much revenue did customers in the {region} region generate each month of {y}?"],
          f"SELECT date_trunc('month', o.order_date)::date AS month, SUM(o.total) AS revenue "
          f"FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.region = '{{region}}' AND {oyr} "
          f"GROUP BY 1 ORDER BY 1", _product(r=regions, y=yrs), cap=5),
        T("d_month_cat_qty", "demo", "time",
          ["How many {category} items were sold each month in {y}?",
           "Show monthly units sold in the {category} category for {y}."],
          f"SELECT date_trunc('month', o.order_date)::date AS month, SUM(oi.quantity) AS units_sold "
          f"FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id "
          f"WHERE p.category = '{{category}}' AND {oyr} GROUP BY 1 ORDER BY 1", _product(c=cats, y=yrs), cap=5),
        T("d_quarter_rev", "demo", "time",
          ["Show quarterly revenue for {y}.", "Break down {y} revenue by quarter."],
          f"SELECT EXTRACT(QUARTER FROM order_date)::int AS quarter, SUM(total) AS revenue FROM orders "
          f"WHERE {yr} GROUP BY 1 ORDER BY 1", yrs),
        T("d_quarter_trunc", "demo", "time",
          ["Show revenue per quarter across the whole order history.",
           "List total revenue for every quarter we have data for."],
          "SELECT date_trunc('quarter', order_date)::date AS quarter, SUM(total) AS revenue FROM orders "
          "GROUP BY 1 ORDER BY 1"),
        T("d_quarter_count", "demo", "time",
          ["How many orders were placed in each quarter of {y}?", "Count orders per quarter in {y}."],
          f"SELECT EXTRACT(QUARTER FROM order_date)::int AS quarter, COUNT(*) AS order_count FROM orders "
          f"WHERE {yr} GROUP BY 1 ORDER BY 1", yrs),
        T("d_quarter_status", "demo", "time",
          ["How many orders with status {status} were placed in each quarter of {y}?",
           "Quarter by quarter, count the {status} orders of {y}."],
          f"SELECT EXTRACT(QUARTER FROM order_date)::int AS quarter, COUNT(*) AS {{status_col}}_orders "
          f"FROM orders WHERE status = '{{status}}' AND {yr} GROUP BY 1 ORDER BY 1", _product(s=st, y=yrs), cap=4),
        T("d_year_quarter", "demo", "time",
          ["Show the number of orders for every year and quarter.",
           "Count orders by year and quarter."],
          "SELECT EXTRACT(YEAR FROM order_date)::int AS year, EXTRACT(QUARTER FROM order_date)::int AS quarter, "
          "COUNT(*) AS order_count FROM orders GROUP BY 1, 2 ORDER BY 1, 2"),
        T("d_year_count", "demo", "time",
          ["How many orders were placed in each year?", "Show the yearly order count."],
          "SELECT EXTRACT(YEAR FROM order_date)::int AS year, COUNT(*) AS order_count FROM orders "
          "GROUP BY 1 ORDER BY 1"),
        T("d_year_avg", "demo", "time",
          ["What is the average order total for each year?", "Show the average order value per year."],
          "SELECT EXTRACT(YEAR FROM order_date)::int AS year, AVG(total) AS average_order_value FROM orders "
          "GROUP BY 1 ORDER BY 1"),
        T("d_year_status", "demo", "time",
          ["How many {status} orders were there per year?", "Count {Status} orders for each year."],
          "SELECT EXTRACT(YEAR FROM order_date)::int AS year, COUNT(*) AS {status_col}_orders FROM orders "
          "WHERE status = '{status}' GROUP BY 1 ORDER BY 1", st),
        T("d_year_region", "demo", "time",
          ["How much did customers in the {region} region spend in each year?",
           "Show yearly revenue from the {region} region."],
          "SELECT EXTRACT(YEAR FROM o.order_date)::int AS year, SUM(o.total) AS revenue FROM orders o "
          "JOIN customers c ON c.id = o.customer_id WHERE c.region = '{region}' GROUP BY 1 ORDER BY 1", regions),
        T("d_month_specific", "demo", "time",
          ["What was the total revenue in {month_name} {y}?", "How much revenue came in during {month_name} {y}?"],
          "SELECT SUM(total) AS revenue FROM orders WHERE order_date >= DATE '{start}' "
          "AND order_date < DATE '{end}'", months, cap=4),
        T("d_month_specific_count", "demo", "time",
          ["Count the orders from {month_name} {y}.", "What was the order count for {month_name} {y}?"],
          "SELECT COUNT(*) AS order_count FROM orders WHERE order_date >= DATE '{start}' "
          "AND order_date < DATE '{end}'", months, cap=4),
        T("d_best_month_orders", "demo", "time",
          ["Which month of {y} had the most orders?", "In {y}, which month saw the highest number of orders?"],
          f"SELECT date_trunc('month', order_date)::date AS month, COUNT(*) AS order_count FROM orders "
          f"WHERE {yr} GROUP BY 1 ORDER BY order_count DESC LIMIT 1", yrs),
        T("d_worst_quarter", "demo", "time",
          ["Which quarter of {y} had the lowest revenue?", "What was the weakest quarter of {y} by revenue?"],
          f"SELECT EXTRACT(QUARTER FROM order_date)::int AS quarter, SUM(total) AS revenue FROM orders "
          f"WHERE {yr} GROUP BY 1 ORDER BY revenue ASC LIMIT 1", yrs),
        # ── status literals (stored lower-case) ──
        T("d_status_count", "demo", "status",
          ["How many orders are {status_phrase}?", "Count the {status} orders.",
           "What is the number of {Status} orders?"],
          "SELECT COUNT(*) AS {status_col}_orders FROM orders WHERE status = '{status}'", st),
        T("d_status_value_year", "demo", "status",
          ["What is the total value of {status} orders in {y}?",
           "How much were the {Status} orders of {y} worth in total?"],
          f"SELECT SUM(total) AS {{status_col}}_value FROM orders WHERE status = '{{status}}' AND {yr}",
          _product(s=st, y=yrs), cap=6),
        T("d_status_region", "demo", "status",
          ["How many orders from the {region} region are {status_phrase}?",
           "Count {Status} orders placed by customers in the {region} region."],
          "SELECT COUNT(o.id) AS {status_col}_orders FROM orders o JOIN customers c ON c.id = o.customer_id "
          "WHERE c.region = '{region}' AND o.status = '{status}'", _product(s=st, r=regions), cap=6),
        T("d_status_big", "demo", "status",
          ["List the id, date and total of {status} orders worth more than {amt}.",
           "Show {Status} orders with a total above {amt} (id, date, total)."],
          "SELECT id, order_date, total FROM orders WHERE status = '{status}' AND total > {amt}",
          _product(s=st, amt=[500, 1500]), cap=5),
        T("d_status_customers", "demo", "status",
          ["Which customers have at least one {status} order?",
           "Show the names and emails of customers with a {Status} order."],
          "SELECT DISTINCT c.name, c.email FROM customers c JOIN orders o ON o.customer_id = c.id "
          "WHERE o.status = '{status}'", st, cap=3),
        T("d_status_pct", "demo", "status",
          ["What percentage of orders in {y} were {status}?",
           "What share of {y} orders ended up {status}, as a percentage?"],
          f"SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE status = '{{status}}') / COUNT(*), 2) "
          f"AS {{status_col}}_pct FROM orders WHERE {yr}", _product(s=st, y=yrs), cap=5),
        T("d_status_breakdown_year", "demo", "status",
          ["Show the number of orders per status for {y}.", "Break down {y} orders by status."],
          f"SELECT status, COUNT(*) AS order_count FROM orders WHERE {yr} GROUP BY status ORDER BY status", yrs),
        # ── top-N: always label + metric ──
        T("d_top_cities_rev", "demo", "top-n",
          ["List the top {n} cities by total revenue.", "Which {n} cities generate the most revenue?"],
          "SELECT c.city, SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id "
          "GROUP BY c.city ORDER BY revenue DESC, c.city LIMIT {n}", ns),
        T("d_top_customers_year", "demo", "top-n",
          ["Who were the top {n} customers by spending in {y}?",
           "Name the {n} biggest spenders of {y} and how much each spent."],
          f"SELECT c.name, SUM(o.total) AS total_spend FROM orders o JOIN customers c ON c.id = o.customer_id "
          f"WHERE {oyr} GROUP BY c.id, c.name ORDER BY total_spend DESC, c.id LIMIT {{n}}",
          _product(n=ns, y=yrs), cap=4),
        T("d_top_customers_orders", "demo", "top-n",
          ["Which {n} customers placed the most orders?", "Show the {n} customers with the highest order count."],
          "SELECT c.name, COUNT(o.id) AS order_count FROM customers c JOIN orders o ON o.customer_id = c.id "
          "GROUP BY c.id, c.name ORDER BY order_count DESC, c.id LIMIT {n}", ns),
        T("d_top_products_cat", "demo", "top-n",
          ["What are the {n} best-selling {category} products by revenue?",
           "Top {n} {category} products by sales revenue, with the revenue."],
          f"SELECT p.name, {rev} AS revenue FROM order_items oi JOIN products p ON p.id = oi.product_id "
          f"WHERE p.category = '{{category}}' GROUP BY p.id, p.name ORDER BY revenue DESC, p.id LIMIT {{n}}",
          _product(c=cats, n=[{"n": 3}, {"n": 5}]), cap=5),
        T("d_bottom_products", "demo", "top-n",
          ["Which {n} products sold the fewest units?", "List the {n} least-sold products and their units sold."],
          "SELECT p.name, SUM(oi.quantity) AS units_sold FROM order_items oi JOIN products p ON p.id = oi.product_id "
          "GROUP BY p.id, p.name ORDER BY units_sold ASC, p.id LIMIT {n}", ns),
        T("d_region_aov", "demo", "top-n",
          ["Which region has the {word} average order value?", "What region shows the {word} average order total?"],
          "SELECT c.region, AVG(o.total) AS average_order_value FROM orders o JOIN customers c ON c.id = o.customer_id "
          "GROUP BY c.region ORDER BY average_order_value {dir} LIMIT 1",
          [{"word": "highest", "dir": "DESC"}, {"word": "lowest", "dir": "ASC"}]),
        T("d_priciest_cat", "demo", "top-n",
          ["Name the {n} most expensive {category} products and their prices.",
           "What are the {n} priciest items in {category}, with prices?"],
          "SELECT name, price FROM products WHERE category = '{category}' ORDER BY price DESC, id LIMIT {n}",
          _product(c=cats, n=[{"n": 3}]), cap=4),
        T("d_top_cities_region", "demo", "top-n",
          ["Which {n} cities in the {region} region have the most customers?",
           "Top {n} cities of the {region} region by customer count."],
          "SELECT city, COUNT(*) AS customer_count FROM customers WHERE region = '{region}' "
          "GROUP BY city ORDER BY customer_count DESC, city LIMIT {n}", _product(r=regions, n=[{"n": 3}])),
        T("d_top_categories_year", "demo", "top-n",
          ["What were the top {n} product categories by units sold in {y}?",
           "Which {n} categories sold the most units in {y}? Include the units."],
          f"SELECT p.category, SUM(oi.quantity) AS units_sold FROM order_items oi "
          f"JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id WHERE {oyr} "
          f"GROUP BY p.category ORDER BY units_sold DESC, p.category LIMIT {{n}}",
          _product(n=[{"n": 3}], y=yrs)),
        T("d_largest_orders_customer", "demo", "top-n",
          ["Which customers placed the {n} largest single orders? Show the customer name and order total.",
           "Show the {n} biggest orders with the customer's name and the total."],
          "SELECT c.name, o.total FROM orders o JOIN customers c ON c.id = o.customer_id "
          "ORDER BY o.total DESC, o.id LIMIT {n}", ns),
        # ── ILIKE ──
        T("d_ilike_product", "demo", "ilike",
          ["Which products have '{kw}' in their name?", "Find products whose name contains '{kw}'."],
          "SELECT name, price FROM products WHERE name ILIKE '%{kw}%'",
          [{"kw": k} for k in ("cricket", "set", "inch", "kit", "smart", "cotton", "book")], cap=5),
        T("d_ilike_customer", "demo", "ilike",
          ["List customers whose name starts with '{letter}'.", "Which customers have a name beginning with {letter}?"],
          "SELECT name, email FROM customers WHERE name ILIKE '{letter}%'",
          [{"letter": x} for x in ("A", "S", "H", "K", "M")], cap=4),
        T("d_ilike_city", "demo", "ilike",
          ["How many customers live in a city whose name starts with '{prefix}'?",
           "Count customers from cities beginning with '{prefix}'."],
          "SELECT COUNT(*) AS customer_count FROM customers WHERE city ILIKE '{prefix}%'",
          [{"prefix": x} for x in ("k", "la", "is", "g")]),
        T("d_ilike_units", "demo", "ilike",
          ["What is the total quantity sold of products with '{kw}' in the name?",
           "How many units of '{kw}' products have been sold?"],
          "SELECT SUM(oi.quantity) AS units_sold FROM order_items oi JOIN products p ON p.id = oi.product_id "
          "WHERE p.name ILIKE '%{kw}%'", [{"kw": k} for k in ("cricket", "set", "smart")]),
        # ── casts / rounding ──
        T("d_cast_items_per_order", "demo", "cast",
          ["What is the average number of items per order?", "On average, how many units does an order contain?"],
          "SELECT ROUND(SUM(quantity)::numeric / COUNT(DISTINCT order_id), 2) AS avg_items_per_order FROM order_items"),
        T("d_cast_region_share", "demo", "cast",
          ["What share of revenue does each region contribute, as a percentage?",
           "Show each region's percentage of total revenue."],
          "SELECT c.region, ROUND(100 * SUM(o.total) / (SELECT SUM(total) FROM orders), 2) AS revenue_share_pct "
          "FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.region ORDER BY c.region"),
        T("d_cast_avg_price_cat", "demo", "cast",
          ["What is the average price of {category} products, rounded to two decimals?",
           "Average {category} product price to 2 decimal places?"],
          "SELECT ROUND(AVG(price), 2) AS average_price FROM products WHERE category = '{category}'", cats, cap=4),
        T("d_cast_units_per_order_cat", "demo", "cast",
          ["On average, how many units of each product category are in an order?",
           "Average units per order for every category."],
          "SELECT p.category, ROUND(SUM(oi.quantity)::numeric / COUNT(DISTINCT oi.order_id), 2) AS avg_units_per_order "
          "FROM order_items oi JOIN products p ON p.id = oi.product_id GROUP BY p.category ORDER BY p.category"),
        T("d_cast_region_pct", "demo", "cast",
          ["What percentage of customers are in the {region} region?",
           "What share of our customers come from the {region} region?"],
          "SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE region = '{region}') / COUNT(*), 2) AS {region_col}_pct "
          "FROM customers", regions),
        # ── INTERVAL ──
        T("d_interval_before", "demo", "interval",
          ["How many orders were placed in the {d} days before {date}?",
           "Count orders from the {d} days leading up to {date}."],
          "SELECT COUNT(*) AS order_count FROM orders WHERE order_date >= DATE '{date}' - INTERVAL '{d} days' "
          "AND order_date < DATE '{date}'",
          _product(d=[30, 60, 90], date=["2024-07-01", "2025-12-31"]), cap=4),
        T("d_interval_signup", "demo", "interval",
          ["How many orders were placed within {d} days of the customer signing up?",
           "Count orders made no later than {d} days after the customer's sign-up."],
          "SELECT COUNT(o.id) AS order_count FROM orders o JOIN customers c ON c.id = o.customer_id "
          "WHERE o.order_date >= c.created_at::date AND o.order_date <= c.created_at + INTERVAL '{d} days'",
          [{"d": 30}, {"d": 90}]),
        T("d_interval_latest", "demo", "interval",
          ["What was the revenue in the last {d} days of the data?",
           "How much revenue came in during the final {d} days before the most recent order?"],
          "SELECT SUM(total) AS revenue FROM orders WHERE order_date > (SELECT MAX(order_date) FROM orders) "
          "- INTERVAL '{d} days'", [{"d": 30}, {"d": 90}]),
        T("d_interval_signup_window", "demo", "interval",
          ["Which customers signed up in the {m} months before {date}?",
           "List customers who joined during the {m} months leading up to {date}."],
          "SELECT name, created_at FROM customers WHERE created_at >= TIMESTAMPTZ '{date}' - INTERVAL '{m} months' "
          "AND created_at < TIMESTAMPTZ '{date}'", _product(m=[3, 6], date=["2024-07-01", "2025-01-01"]), cap=3),
        T("d_days_to_first_order", "demo", "interval",
          ["How many days passed between each customer's sign-up and their first order?",
           "For every customer with orders, show the days from sign-up to first order."],
          "SELECT c.name, MIN(o.order_date) - c.created_at::date AS days_to_first_order FROM customers c "
          "JOIN orders o ON o.customer_id = c.id GROUP BY c.id, c.name, c.created_at"),
        # ── FILTER ──
        T("d_filter_region", "demo", "filter",
          ["For each region, how many orders were {a} and how many were {b}?",
           "Per region, count {a} orders and {b} orders side by side."],
          "SELECT c.region, COUNT(*) FILTER (WHERE o.status = '{a}') AS {a}_orders, "
          "COUNT(*) FILTER (WHERE o.status = '{b}') AS {b}_orders FROM orders o "
          "JOIN customers c ON c.id = o.customer_id GROUP BY c.region ORDER BY c.region",
          [{"a": "completed", "b": "cancelled"}, {"a": "shipped", "b": "pending"}]),
        T("d_filter_year_compare", "demo", "filter",
          ["Compare 2024 and 2025 revenue for each product category.",
           "For every category, show sales revenue in 2024 next to 2025."],
          f"SELECT p.category, {rev} FILTER (WHERE o.order_date >= DATE '2024-01-01' AND o.order_date < DATE '2025-01-01') "
          f"AS revenue_2024, {rev} FILTER (WHERE o.order_date >= DATE '2025-01-01' AND o.order_date < DATE '2026-01-01') "
          f"AS revenue_2025 FROM order_items oi JOIN orders o ON o.id = oi.order_id "
          f"JOIN products p ON p.id = oi.product_id GROUP BY p.category ORDER BY p.category"),
        T("d_filter_month_cancel", "demo", "filter",
          ["For each month of {y}, show the total number of orders and how many were cancelled.",
           "Monthly in {y}: all orders versus cancelled orders."],
          f"SELECT date_trunc('month', order_date)::date AS month, COUNT(*) AS total_orders, "
          f"COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled_orders FROM orders WHERE {yr} "
          f"GROUP BY 1 ORDER BY 1", yrs),
        # ── CTEs ──
        T("d_cte_above_avg", "demo", "cte",
          ["Which customers spent more than the average customer?",
           "List customers whose total spend is above the average customer's spend."],
          "WITH spend AS (SELECT c.id, c.name, SUM(o.total) AS total_spend FROM customers c "
          "JOIN orders o ON o.customer_id = c.id GROUP BY c.id, c.name) SELECT name, total_spend FROM spend "
          "WHERE total_spend > (SELECT AVG(total_spend) FROM spend) ORDER BY total_spend DESC"),
        T("d_cte_first_order", "demo", "cte",
          ["How many customers placed their first order in {y}?",
           "Count customers whose very first order was in {y}."],
          "WITH first_orders AS (SELECT customer_id, MIN(order_date) AS first_order_date FROM orders "
          "GROUP BY customer_id) SELECT COUNT(*) AS customer_count FROM first_orders "
          "WHERE first_order_date >= DATE '{y}-01-01' AND first_order_date < DATE '{y1}-01-01'", yrs),
        T("d_cte_no_order_year", "demo", "cte",
          ["Which customers did not place any order in {y}?", "List customers with no orders during {y}."],
          "SELECT c.name, c.email FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o "
          "WHERE o.customer_id = c.id AND o.order_date >= DATE '{y}-01-01' AND o.order_date < DATE '{y1}-01-01')",
          yrs),
        T("d_cte_orders_per_customer", "demo", "cte",
          ["What is the average number of orders per customer, counting only customers who ordered?",
           "Among customers with orders, how many orders does each place on average?"],
          "WITH per_customer AS (SELECT customer_id, COUNT(*) AS order_count FROM orders GROUP BY customer_id) "
          "SELECT ROUND(AVG(order_count), 2) AS avg_orders_per_customer FROM per_customer"),
        T("d_cte_months_above_avg", "demo", "cte",
          ["Which months of {y} had revenue above that year's monthly average?",
           "Show the months in {y} whose revenue beat the average month."],
          f"WITH monthly AS (SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue "
          f"FROM orders WHERE {yr} GROUP BY 1) SELECT month, revenue FROM monthly "
          f"WHERE revenue > (SELECT AVG(revenue) FROM monthly) ORDER BY month", yrs),
        # ── window functions ──
        T("d_win_rank_cat", "demo", "window",
          ["Rank the products in the {category} category by revenue.",
           "Give each {category} product a revenue rank."],
          f"SELECT p.name, {rev} AS revenue, RANK() OVER (ORDER BY {rev} DESC) AS revenue_rank "
          f"FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE p.category = '{{category}}' "
          f"GROUP BY p.id, p.name ORDER BY revenue_rank", cats, cap=3),
        T("d_win_best_per_cat", "demo", "window",
          ["What is the best-selling product in each category by units sold?",
           "For every category, which product sold the most units?"],
          "WITH ranked AS (SELECT p.category, p.name, SUM(oi.quantity) AS units_sold, "
          "ROW_NUMBER() OVER (PARTITION BY p.category ORDER BY SUM(oi.quantity) DESC, p.id) AS rn "
          "FROM order_items oi JOIN products p ON p.id = oi.product_id GROUP BY p.category, p.id, p.name) "
          "SELECT category, name, units_sold FROM ranked WHERE rn = 1 ORDER BY category"),
        T("d_win_running", "demo", "window",
          ["Show the running total of revenue by month for {y}.",
           "Cumulative monthly revenue through {y}."],
          f"SELECT month, revenue, SUM(revenue) OVER (ORDER BY month) AS running_revenue FROM "
          f"(SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue FROM orders "
          f"WHERE {yr} GROUP BY 1) m ORDER BY month", yrs),
        T("d_win_lag", "demo", "window",
          ["How did the number of orders change from month to month in {y}?",
           "Month-over-month change in order count for {y}."],
          f"WITH monthly AS (SELECT date_trunc('month', order_date)::date AS month, COUNT(*) AS order_count "
          f"FROM orders WHERE {yr} GROUP BY 1) SELECT month, order_count, "
          f"order_count - LAG(order_count) OVER (ORDER BY month) AS change_from_previous_month "
          f"FROM monthly ORDER BY month", yrs),
        T("d_win_top_customer_region", "demo", "window",
          ["Who is the top-spending customer in each region?",
           "For every region, name the customer who spent the most and the amount."],
          "WITH ranked AS (SELECT c.region, c.name, SUM(o.total) AS total_spend, "
          "ROW_NUMBER() OVER (PARTITION BY c.region ORDER BY SUM(o.total) DESC, c.id) AS rn "
          "FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.region, c.id, c.name) "
          "SELECT region, name, total_spend FROM ranked WHERE rn = 1 ORDER BY region"),
        T("d_win_rank_regions", "demo", "window",
          ["Rank the regions by number of customers.", "Give each region a rank by customer count."],
          "SELECT region, COUNT(*) AS customer_count, RANK() OVER (ORDER BY COUNT(*) DESC) AS region_rank "
          "FROM customers GROUP BY region ORDER BY region_rank"),
        # ── joins that need the right table for the count ──
        T("d_join_region_orders", "demo", "join",
          ["How many orders came from customers in the {region} region?",
           "Count the orders placed by {region} region customers."],
          "SELECT COUNT(o.id) AS order_count FROM orders o JOIN customers c ON c.id = o.customer_id "
          "WHERE c.region = '{region}'", regions),
        T("d_join_orders_per_region", "demo", "join",
          ["Show the number of orders per customer region.", "Count orders grouped by the customer's region."],
          "SELECT c.region, COUNT(o.id) AS order_count FROM orders o JOIN customers c ON c.id = o.customer_id "
          "GROUP BY c.region ORDER BY c.region"),
        T("d_join_qty_city", "demo", "join",
          ["What is the total quantity of items sold to each city?", "Units sold per customer city."],
          "SELECT c.city, SUM(oi.quantity) AS units_sold FROM order_items oi JOIN orders o ON o.id = oi.order_id "
          "JOIN customers c ON c.id = o.customer_id GROUP BY c.city ORDER BY c.city"),
        T("d_join_city_rev_year", "demo", "join",
          ["How much revenue did customers from {city} generate in {y}?",
           "Total {y} spending by customers based in {city}?"],
          f"SELECT SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id "
          f"WHERE c.city = '{{city}}' AND {oyr}", _product(c=cities, y=yrs), cap=4),
    ]


def hr_templates() -> list:
    yrs = _years(2023, 2024, 2025)
    depts = [{"dept": d} for d in ("Engineering", "Sales", "Finance", "Marketing", "Customer Support")]
    statuses = [{"status": "active", "status_phrase": "currently active", "status_col": "active"},
                {"status": "on_leave", "status_phrase": "on leave", "status_col": "on_leave"},
                {"status": "terminated", "status_phrase": "terminated", "status_col": "terminated"}]
    ns = [{"n": n} for n in (3, 5)]
    pay_yr = "paid_on >= DATE '{y}-01-01' AND paid_on < DATE '{y1}-01-01'"
    return [
        T("h_month_hires", "hr", "time",
          ["How many employees were hired in each month of {y}?", "Monthly hiring counts for {y}."],
          "SELECT date_trunc('month', hire_date)::date AS month, COUNT(*) AS hires FROM employees "
          "WHERE hire_date >= DATE '{y}-01-01' AND hire_date < DATE '{y1}-01-01' GROUP BY 1 ORDER BY 1", yrs),
        T("h_quarter_payroll", "hr", "time",
          ["What was the total payroll paid in each quarter of {y}?", "Quarterly salary spend for {y}."],
          f"SELECT EXTRACT(QUARTER FROM paid_on)::int AS quarter, SUM(amount) AS payroll FROM salary_payments "
          f"WHERE {pay_yr} GROUP BY 1 ORDER BY 1", yrs),
        T("h_month_payroll_dept", "hr", "time",
          ["Show monthly salary payments for the {dept} department in {y}.",
           "How much did {dept} pay out in salaries each month of {y}?"],
          "SELECT date_trunc('month', sp.paid_on)::date AS month, SUM(sp.amount) AS payroll "
          "FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id "
          "JOIN departments d ON d.id = e.department_id WHERE d.name = '{dept}' "
          "AND sp.paid_on >= DATE '{y}-01-01' AND sp.paid_on < DATE '{y1}-01-01' GROUP BY 1 ORDER BY 1",
          _product(d=depts, y=yrs), cap=4),
        T("h_year_hires", "hr", "time",
          ["How many people were hired each year?", "Show yearly hire counts."],
          "SELECT EXTRACT(YEAR FROM hire_date)::int AS year, COUNT(*) AS hires FROM employees GROUP BY 1 ORDER BY 1"),
        T("h_status_count", "hr", "status",
          ["How many employees are {status_phrase}?", "Count the employees whose status is {status_phrase}."],
          "SELECT COUNT(*) AS {status_col}_employees FROM employees WHERE status = '{status}'", statuses),
        T("h_status_dept", "hr", "status",
          ["List the {status_phrase} employees in {dept}.", "Which {dept} employees are {status_phrase}?"],
          "SELECT e.first_name, e.last_name FROM employees e JOIN departments d ON d.id = e.department_id "
          "WHERE e.status = '{status}' AND d.name = '{dept}'", _product(s=statuses, d=depts), cap=4),
        T("h_top_dept_salary", "hr", "top-n",
          ["Which {n} departments have the highest average salary?",
           "Top {n} departments by average salary, with the average."],
          "SELECT d.name AS department, ROUND(AVG(e.salary), 2) AS average_salary FROM employees e "
          "JOIN departments d ON d.id = e.department_id GROUP BY d.id, d.name "
          "ORDER BY average_salary DESC, d.id LIMIT {n}", ns),
        T("h_top_paid_dept", "hr", "top-n",
          ["Who are the {n} highest-paid employees in {dept}?", "Show the {n} top earners in {dept} with salaries."],
          "SELECT e.first_name, e.last_name, e.salary FROM employees e JOIN departments d ON d.id = e.department_id "
          "WHERE d.name = '{dept}' ORDER BY e.salary DESC, e.id LIMIT {n}", _product(n=ns, d=depts), cap=4),
        T("h_top_dept_payroll_year", "hr", "top-n",
          ["Which department spent the most on salaries in {y}?", "Which department had the largest payroll in {y}?"],
          "SELECT d.name AS department, SUM(sp.amount) AS payroll FROM salary_payments sp "
          "JOIN employees e ON e.id = sp.employee_id JOIN departments d ON d.id = e.department_id "
          "WHERE sp.paid_on >= DATE '{y}-01-01' AND sp.paid_on < DATE '{y1}-01-01' "
          "GROUP BY d.id, d.name ORDER BY payroll DESC LIMIT 1", yrs, cap=2),
        T("h_ilike_title", "hr", "ilike",
          ["Which employees have '{kw}' in their job title?", "Find staff whose job title mentions {kw}."],
          "SELECT first_name, last_name, job_title FROM employees WHERE job_title ILIKE '%{kw}%'",
          [{"kw": k} for k in ("engineer", "manager", "analyst")]),
        T("h_ilike_email", "hr", "ilike",
          ["Find employees whose email ends with '{domain}'.", "Which employees use an {domain} email address?"],
          "SELECT first_name, last_name, email FROM employees WHERE email ILIKE '%{domain}'",
          [{"domain": "@contractor.io"}, {"domain": "@gmail.com"}]),
        T("h_cast_remote_pct", "hr", "cast",
          ["What percentage of employees work remotely?", "What share of staff is remote, in percent?"],
          "SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE is_remote) / COUNT(*), 2) AS remote_pct FROM employees"),
        T("h_cast_avg_salary", "hr", "cast",
          ["What is the average salary in {dept}, rounded to whole numbers?",
           "Average {dept} salary without decimals?"],
          "SELECT ROUND(AVG(e.salary)) AS average_salary FROM employees e JOIN departments d ON d.id = e.department_id "
          "WHERE d.name = '{dept}'", depts, cap=2),
        T("h_interval_recent_hires", "hr", "interval",
          ["Who was hired in the last {d} days?", "List employees who joined within the past {d} days."],
          "SELECT first_name, last_name, hire_date FROM employees WHERE hire_date >= CURRENT_DATE - INTERVAL '{d} days'",
          [{"d": 30}, {"d": 90}]),
        T("h_interval_sick", "hr", "interval",
          ["How many sick-leave requests started in the last {m} months?",
           "Count sick leave requests from the past {m} months."],
          "SELECT COUNT(*) AS sick_requests FROM leave_requests WHERE leave_type = 'sick' "
          "AND start_date >= CURRENT_DATE - INTERVAL '{m} months'", [{"m": 3}, {"m": 6}]),
        T("h_filter_dept_status", "hr", "filter",
          ["For each department, how many employees are active and how many are on leave?",
           "Per department: active headcount and on-leave headcount."],
          "SELECT d.name AS department, COUNT(*) FILTER (WHERE e.status = 'active') AS active_employees, "
          "COUNT(*) FILTER (WHERE e.status = 'on_leave') AS on_leave_employees FROM employees e "
          "JOIN departments d ON d.id = e.department_id GROUP BY d.id, d.name ORDER BY d.name"),
        T("h_cte_above_dept_avg", "hr", "cte",
          ["Which employees earn more than their department's average salary?",
           "List people paid above the average of their own department."],
          "WITH dept_avg AS (SELECT department_id, AVG(salary) AS avg_salary FROM employees GROUP BY department_id) "
          "SELECT e.first_name, e.last_name, e.salary FROM employees e "
          "JOIN dept_avg da ON da.department_id = e.department_id WHERE e.salary > da.avg_salary"),
        T("h_win_rank_salary", "hr", "window",
          ["Rank employees by salary within each department.", "Show each employee's salary rank inside their department."],
          "SELECT d.name AS department, e.first_name, e.last_name, e.salary, "
          "RANK() OVER (PARTITION BY e.department_id ORDER BY e.salary DESC) AS salary_rank "
          "FROM employees e JOIN departments d ON d.id = e.department_id ORDER BY d.name, salary_rank"),
        T("h_self_join_manager", "hr", "join",
          ["List each employee with their manager's name.", "Show every employee next to the name of their manager."],
          "SELECT e.first_name, e.last_name, m.first_name AS manager_first_name, m.last_name AS manager_last_name "
          "FROM employees e JOIN employees m ON m.id = e.manager_id"),
        T("h_win_lag_payroll", "hr", "window",
          ["How did total payroll change month over month in {y}?", "Month-over-month payroll difference for {y}."],
          f"WITH monthly AS (SELECT date_trunc('month', paid_on)::date AS month, SUM(amount) AS payroll "
          f"FROM salary_payments WHERE {pay_yr} GROUP BY 1) SELECT month, payroll, "
          f"payroll - LAG(payroll) OVER (ORDER BY month) AS change_from_previous_month FROM monthly ORDER BY month",
          yrs, cap=2),
        T("h_location_count", "hr", "join",
          ["How many employees work in each office location?", "Headcount per department location."],
          "SELECT d.location, COUNT(e.id) AS employee_count FROM departments d "
          "JOIN employees e ON e.department_id = d.id GROUP BY d.location ORDER BY d.location"),
        T("h_leave_approved", "hr", "status",
          ["How many approved {leave} leave requests were there in {y}?",
           "Count {leave} leave requests that were approved in {y}."],
          "SELECT COUNT(*) AS approved_requests FROM leave_requests WHERE leave_type = '{leave}' AND approved "
          "AND start_date >= DATE '{y}-01-01' AND start_date < DATE '{y1}-01-01'",
          _product(l=[{"leave": x} for x in ("annual", "sick", "unpaid")], y=yrs), cap=3),
    ]


def saas_templates() -> list:
    yrs = _years(2024, 2025)
    inv = [{"status": s, "Status": s.title(), "status_col": s} for s in ("paid", "open", "overdue", "void")]
    plans = [{"plan": p, "Plan": p.title()} for p in ("free", "pro", "enterprise")]
    prios = [{"priority": p} for p in ("low", "normal", "high", "urgent")]
    ns = [{"n": n} for n in (3, 5, 10)]
    iss_yr = "issued_on >= DATE '{y}-01-01' AND issued_on < DATE '{y1}-01-01'"
    return [
        T("s_month_signups", "saas", "time",
          ["How many accounts signed up each month in {y}?", "Monthly new account sign-ups for {y}."],
          "SELECT date_trunc('month', signed_up_at)::date AS month, COUNT(*) AS signups FROM accounts "
          "WHERE signed_up_at >= TIMESTAMPTZ '{y}-01-01' AND signed_up_at < TIMESTAMPTZ '{y1}-01-01' "
          "GROUP BY 1 ORDER BY 1", yrs),
        T("s_month_invoice_status", "saas", "time",
          ["What was the monthly amount of {status} invoices in {y}?",
           "Month by month, total the {Status} invoices issued in {y}."],
          f"SELECT date_trunc('month', issued_on)::date AS month, SUM(amount) AS {{status_col}}_amount "
          f"FROM invoices WHERE status = '{{status}}' AND {iss_yr} GROUP BY 1 ORDER BY 1",
          _product(s=inv, y=yrs), cap=4),
        T("s_quarter_tickets", "saas", "time",
          ["Show the number of support tickets opened per quarter in {y}.", "Quarterly ticket volume for {y}."],
          "SELECT EXTRACT(QUARTER FROM opened_at)::int AS quarter, COUNT(*) AS tickets FROM support_tickets "
          "WHERE opened_at >= TIMESTAMPTZ '{y}-01-01' AND opened_at < TIMESTAMPTZ '{y1}-01-01' "
          "GROUP BY 1 ORDER BY 1", yrs),
        T("s_year_plan_paid", "saas", "time",
          ["What was the paid invoice total per plan for each year?", "Yearly paid revenue split by plan."],
          "SELECT EXTRACT(YEAR FROM i.issued_on)::int AS year, a.plan, SUM(i.amount) AS paid_amount "
          "FROM invoices i JOIN accounts a ON a.id = i.account_id WHERE i.status = 'paid' "
          "GROUP BY 1, a.plan ORDER BY 1, a.plan"),
        T("s_month_prio_tickets", "saas", "time",
          ["How many {priority}-priority tickets were opened each month of {y}?",
           "Monthly count of {priority} priority tickets in {y}."],
          "SELECT date_trunc('month', opened_at)::date AS month, COUNT(*) AS tickets FROM support_tickets "
          "WHERE priority = '{priority}' AND opened_at >= TIMESTAMPTZ '{y}-01-01' "
          "AND opened_at < TIMESTAMPTZ '{y1}-01-01' GROUP BY 1 ORDER BY 1", _product(p=prios, y=yrs), cap=3),
        T("s_best_signup_month", "saas", "time",
          ["Which month of {y} had the most new sign-ups?", "Busiest sign-up month of {y}?"],
          "SELECT date_trunc('month', signed_up_at)::date AS month, COUNT(*) AS signups FROM accounts "
          "WHERE signed_up_at >= TIMESTAMPTZ '{y}-01-01' AND signed_up_at < TIMESTAMPTZ '{y1}-01-01' "
          "GROUP BY 1 ORDER BY signups DESC LIMIT 1", yrs),
        T("s_status_count", "saas", "status",
          ["How many invoices are {status}?", "Count the {Status} invoices."],
          "SELECT COUNT(*) AS {status_col}_invoices FROM invoices WHERE status = '{status}'", inv),
        T("s_status_plan", "saas", "status",
          ["What is the total amount of {Status} invoices for {Plan} accounts?",
           "Sum the {status} invoices of accounts on the {plan} plan."],
          "SELECT SUM(i.amount) AS {status_col}_amount FROM invoices i JOIN accounts a ON a.id = i.account_id "
          "WHERE i.status = '{status}' AND a.plan = '{plan}'", _product(s=inv, p=plans), cap=4),
        T("s_top_paid", "saas", "top-n",
          ["Which {n} accounts have paid the most?", "Top {n} customers by paid invoice amount."],
          "SELECT a.company_name, SUM(i.amount) AS total_paid FROM invoices i JOIN accounts a ON a.id = i.account_id "
          "WHERE i.status = 'paid' GROUP BY a.id, a.company_name ORDER BY total_paid DESC, a.id LIMIT {n}", ns),
        T("s_top_countries_plan", "saas", "top-n",
          ["Which {n} countries have the most {plan} accounts?", "Top {n} countries by number of {Plan} accounts."],
          "SELECT country, COUNT(*) AS account_count FROM accounts WHERE plan = '{plan}' "
          "GROUP BY country ORDER BY account_count DESC, country LIMIT {n}",
          _product(n=[{"n": 3}, {"n": 5}], p=plans), cap=3),
        T("s_top_ticket_accounts", "saas", "top-n",
          ["Which {n} accounts opened the most {priority}-priority tickets?",
           "Top {n} accounts by number of {priority} tickets."],
          "SELECT a.company_name, COUNT(t.id) AS ticket_count FROM support_tickets t "
          "JOIN accounts a ON a.id = t.account_id WHERE t.priority = '{priority}' "
          "GROUP BY a.id, a.company_name ORDER BY ticket_count DESC, a.id LIMIT {n}",
          _product(n=[{"n": 5}], p=prios), cap=3),
        T("s_ilike_company", "saas", "ilike",
          ["Find accounts whose company name contains '{kw}'.", "Which companies have '{kw}' in their name?"],
          "SELECT company_name, country FROM accounts WHERE company_name ILIKE '%{kw}%'",
          [{"kw": k} for k in ("tech", "health", "labs")]),
        T("s_cast_resolution", "saas", "cast",
          ["What is the average resolution time in hours for resolved tickets?",
           "On average, how many hours does it take to resolve a ticket?"],
          "SELECT ROUND(AVG(EXTRACT(EPOCH FROM (closed_at - opened_at)) / 3600)::numeric, 2) AS avg_resolution_hours "
          "FROM support_tickets WHERE status = 'resolved' AND closed_at IS NOT NULL"),
        T("s_cast_avg_invoice_industry", "saas", "cast",
          ["What was the average invoice amount per industry in {y}?", "Average {y} invoice value by industry."],
          "SELECT a.industry, ROUND(AVG(i.amount), 2) AS average_invoice FROM invoices i "
          "JOIN accounts a ON a.id = i.account_id WHERE i.issued_on >= DATE '{y}-01-01' "
          "AND i.issued_on < DATE '{y1}-01-01' GROUP BY a.industry ORDER BY a.industry", yrs),
        T("s_interval_recent_tickets", "saas", "interval",
          ["How many tickets were opened in the last {d} days?", "Ticket count for the past {d} days?"],
          "SELECT COUNT(*) AS tickets FROM support_tickets WHERE opened_at >= now() - INTERVAL '{d} days'",
          [{"d": 7}, {"d": 30}]),
        T("s_interval_overdue", "saas", "interval",
          ["Which open invoices are more than {d} days past their due date?",
           "List open invoices overdue by over {d} days."],
          "SELECT id, account_id, due_on, amount FROM invoices WHERE status = 'open' "
          "AND due_on < CURRENT_DATE - INTERVAL '{d} days'", [{"d": 30}, {"d": 60}]),
        T("s_filter_plan_invoices", "saas", "filter",
          ["For each plan, count paid and overdue invoices.", "Per plan: number of paid versus overdue invoices."],
          "SELECT a.plan, COUNT(*) FILTER (WHERE i.status = 'paid') AS paid_invoices, "
          "COUNT(*) FILTER (WHERE i.status = 'overdue') AS overdue_invoices FROM invoices i "
          "JOIN accounts a ON a.id = i.account_id GROUP BY a.plan ORDER BY a.plan"),
        T("s_never_ticket", "saas", "cte",
          ["Which accounts have never opened a support ticket?", "List accounts without any support tickets."],
          "SELECT a.company_name FROM accounts a WHERE NOT EXISTS "
          "(SELECT 1 FROM support_tickets t WHERE t.account_id = a.id)"),
        T("s_cte_heavy_usage", "saas", "cte",
          ["Which accounts used more API calls than the average account in {y}?",
           "List accounts whose {y} API usage was above average."],
          "WITH account_usage AS (SELECT account_id, SUM(quantity) AS api_calls FROM usage_events "
          "WHERE event_type = 'api_call' AND occurred_at >= TIMESTAMPTZ '{y}-01-01' "
          "AND occurred_at < TIMESTAMPTZ '{y1}-01-01' GROUP BY account_id) "
          "SELECT a.company_name, u.api_calls FROM account_usage u JOIN accounts a ON a.id = u.account_id "
          "WHERE u.api_calls > (SELECT AVG(api_calls) FROM account_usage) ORDER BY u.api_calls DESC", yrs),
        T("s_win_running_usage", "saas", "window",
          ["Show each account's monthly API usage in {y} with a running total.",
           "Per account, monthly API calls in {y} and the cumulative total."],
          "WITH monthly AS (SELECT account_id, date_trunc('month', occurred_at)::date AS month, "
          "SUM(quantity) AS api_calls FROM usage_events WHERE event_type = 'api_call' "
          "AND occurred_at >= TIMESTAMPTZ '{y}-01-01' AND occurred_at < TIMESTAMPTZ '{y1}-01-01' "
          "GROUP BY account_id, 2) SELECT a.company_name, m.month, m.api_calls, "
          "SUM(m.api_calls) OVER (PARTITION BY m.account_id ORDER BY m.month) AS running_api_calls "
          "FROM monthly m JOIN accounts a ON a.id = m.account_id ORDER BY a.company_name, m.month", yrs, cap=1),
        T("s_win_largest_invoice", "saas", "window",
          ["What is the largest invoice for each account?", "Show every account's biggest invoice amount and date."],
          "WITH ranked AS (SELECT a.company_name, i.issued_on, i.amount, "
          "ROW_NUMBER() OVER (PARTITION BY i.account_id ORDER BY i.amount DESC, i.id) AS rn "
          "FROM invoices i JOIN accounts a ON a.id = i.account_id) "
          "SELECT company_name, issued_on, amount FROM ranked WHERE rn = 1 ORDER BY company_name"),
    ]


# ── Template expansion ────────────────────────────────────────────────────────

def _tables_in_order(sql: str) -> list:
    """Real tables the query reads, in order of first appearance (CTE names excluded)."""
    tree = sqlglot.parse_one(sql, read="postgres")
    ctes = {c.alias_or_name.lower() for c in tree.find_all(exp.CTE)}
    seen = []
    for t in tree.find_all(exp.Table):
        name = t.name
        if name and name.lower() not in ctes and name not in seen:
            seen.append(name)
    # find_all is breadth-first; re-sort by position in the SQL text for a FROM/JOIN order
    return sorted(seen, key=lambda n: re.search(rf"\b{re.escape(n)}\b", sql).start())


def prune_schema(schema_json: dict, tables: list) -> dict:
    """Same rule as schema_linker.plan_query/_prune_table: kept tables in query order,
    FK references to dropped tables removed."""
    tmap = {t["name"]: t for t in schema_json["tables"]}
    keep = set(tables)
    out = []
    for name in tables:
        if name not in tmap:
            continue
        cols = []
        for c in tmap[name]["columns"]:
            c = dict(c)
            if c.get("is_foreign_key") and c.get("references_table") not in keep:
                c.update(is_foreign_key=False, references_table=None, references_column=None)
            cols.append(c)
        out.append({**tmap[name], "columns": cols})
    return {"tables": out}


def expand_templates(templates: list, schemas: dict, rng: random.Random) -> list:
    candidates = []
    for tpl in templates:
        params = list(tpl["params"])
        if tpl["cap"] and len(params) > tpl["cap"]:
            params = rng.sample(params, tpl["cap"])
        for p_idx, params_ in enumerate(params):
            question = rng.choice(tpl["questions"]).format(**params_)
            sql = tpl["sql"].format(**params_)
            schema_json = schemas[tpl["schema"]]
            view = "full"
            if rng.random() < 0.5:
                pruned = prune_schema(schema_json, _tables_in_order(sql))
                if len(pruned["tables"]) < len(schema_json["tables"]):
                    schema_json, view = pruned, "pruned"
            candidates.append({
                "template": tpl["tid"], "schema": tpl["schema"], "category": tpl["category"],
                "question": question, "gold_sql": sql, "schema_view": view,
                "schema_ddl": format_schema_as_ddl(schema_json),
            })
    return candidates


# ── Gold verification ─────────────────────────────────────────────────────────

def pg_connect(dsn: str):
    import psycopg
    conn = psycopg.connect(dsn, connect_timeout=10)
    conn.read_only = True              # every transaction of this session starts READ ONLY
    return conn


def run_read_only(conn, sql: str) -> list:
    with conn.transaction():
        conn.execute("SET TRANSACTION READ ONLY")
        conn.execute("SET LOCAL statement_timeout = '30s'")
        return conn.execute(sql).fetchall()


def stub_query(sql: str, schema_json: dict) -> str:
    """Wraps a query on an invented schema in typed CTE stand-ins of its tables (one all-NULL
    row each, so COUNT(*) is never 0 in a divisor). Nothing is created in the database."""
    ctes = []
    for table in schema_json["tables"]:
        cols = ", ".join(f"NULL::{c['type']} AS {c['name']}" for c in table["columns"])
        ctes.append(f"{table['name']} AS (SELECT {cols})")
    return f"WITH {', '.join(ctes)} SELECT * FROM ({sql.rstrip().rstrip(';')}) AS q"


def live_demo_values(conn) -> dict:
    def col(sql):
        return [r[0] for r in conn.execute(sql).fetchall()]
    values = {
        "statuses":   col("SELECT DISTINCT status FROM orders ORDER BY 1"),
        "regions":    col("SELECT DISTINCT region FROM customers ORDER BY 1"),
        "categories": col("SELECT DISTINCT category FROM products ORDER BY 1"),
        "cities":     col("SELECT city FROM customers GROUP BY city ORDER BY COUNT(*) DESC, city"),
    }
    conn.rollback()
    return values


# ── Overlap guard against pg_test ─────────────────────────────────────────────

def _norm_q(text: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", "", re.sub(r"\s+", " ", text.lower())).strip()


class PgTestGuard:
    def __init__(self, pg_test_path: Path):
        from rapidfuzz import fuzz, process
        self._fuzz, self._process = fuzz, process
        records = read_jsonl(pg_test_path)
        self.questions = [r.get("question") or split_user(r)[0] for r in records]
        self.norm = [_norm_q(q) for q in self.questions]
        self.golds = {normalise_sql(r.get("gold_sql") or assistant_of(r), "postgres"): q
                      for r, q in zip(records, self.questions)}

    def best_match(self, question: str) -> tuple:
        match = self._process.extractOne(_norm_q(question), self.norm, scorer=self._fuzz.ratio)
        return (match[1], self.questions[match[2]]) if match else (0.0, "")

    def gold_clash(self, sql: str):
        """The pg_test question whose gold SQL is identical to `sql`, else None."""
        return self.golds.get(normalise_sql(sql, "postgres"))


# ── Main ──────────────────────────────────────────────────────────────────────

def make_templates(conn, guard: PgTestGuard, seed: int, valid_frac: float) -> tuple:
    import psycopg
    from build_test_sets import fetch_pg_schema
    demo_schema = fetch_pg_schema(conn)
    values = live_demo_values(conn)
    print(f"Demo DB values: statuses={values['statuses']} regions={values['regions']} "
          f"categories={values['categories']} cities={len(values['cities'])}")

    schemas = {"demo": demo_schema, "hr": HR_SCHEMA, "saas": SAAS_SCHEMA}
    templates = demo_templates(values) + hr_templates() + saas_templates()
    rng = random.Random(seed)
    candidates = expand_templates(templates, schemas, rng)

    kept, drops, near = [], Counter(), []
    max_kept = (0.0, "", "")
    seen_q = set()
    for cand in candidates:
        key = (cand["schema"], _norm_q(cand["question"]))
        if key in seen_q:
            drops["duplicate question"] += 1
            continue
        ratio, closest = guard.best_match(cand["question"])
        if ratio >= NEAR_DUP_RATIO:
            drops[f"pg_test near-duplicate (ratio >= {NEAR_DUP_RATIO})"] += 1
            near.append((ratio, cand["question"], closest))
            continue
        clash = guard.gold_clash(cand["gold_sql"]) if cand["schema"] == "demo" else None
        if clash:
            drops["gold identical to a pg_test gold"] += 1
            near.append((guard._fuzz.ratio(_norm_q(cand["question"]), _norm_q(clash)), cand["question"],
                         "(identical gold SQL) " + clash))
            continue
        try:
            sqlglot.parse_one(cand["gold_sql"], read="postgres")
        except Exception as e:                       # noqa: BLE001
            drops["sqlglot parse error"] += 1
            print(f"  PARSE FAIL {cand['template']}: {e}")
            continue
        ok, error = is_approved(cand["gold_sql"], cand["schema_ddl"])
        if not ok:
            drops["validator not APPROVED"] += 1
            print(f"  VALIDATOR {cand['template']}: {error}")
            continue
        try:
            if cand["schema"] == "demo":
                rows = run_read_only(conn, cand["gold_sql"])
                if not rows:
                    drops["demo gold returned 0 rows"] += 1
                    print(f"  NO ROWS {cand['template']}: {cand['question']}")
                    continue
                cand["gold_rows"] = len(rows)
            else:
                run_read_only(conn, stub_query(cand["gold_sql"], schemas[cand["schema"]]))
                cand["gold_rows"] = None
        except psycopg.Error as e:
            drops["PostgreSQL error"] += 1
            print(f"  PG ERROR {cand['template']}: {str(e).splitlines()[0]}")
            continue
        seen_q.add(key)
        if ratio > max_kept[0]:
            max_kept = (ratio, cand["question"], closest)
        kept.append(cand)

    # ~valid_frac of each template's examples are held out for evaluation
    by_tpl = defaultdict(list)
    for cand in kept:
        by_tpl[cand["template"]].append(cand)
    vrng = random.Random(f"{seed}:valid")
    n_valid_target = round(len(kept) * valid_frac)
    eligible = sorted(t for t, items in by_tpl.items() if len(items) >= 3)
    vrng.shuffle(eligible)
    valid_ids = {id(by_tpl[t][vrng.randrange(len(by_tpl[t]))]) for t in eligible[:n_valid_target]}

    records, counters = [], Counter()
    for idx, cand in enumerate(kept, start=1):
        split = "valid" if id(cand) in valid_ids else "train"
        counters[(cand["schema"], split)] += 1
        records.append({
            "id":          f"pgt_{cand['schema']}_{idx:04d}",
            "source":      "pg_template",
            "split":       split,
            "db_id":       DB_IDS[cand["schema"]],
            "schema":      cand["schema"],
            "template":    cand["template"],
            "category":    cand["category"],
            "schema_view": cand["schema_view"],
            "question":    cand["question"],
            "gold_sql":    cand["gold_sql"],
            "gold_rows":   cand["gold_rows"],
            "messages":    build_messages(cand["question"], cand["schema_ddl"], cand["gold_sql"]),
        })
    report = {"templates": len(templates), "candidates": len(candidates), "kept": len(kept),
              "drops": dict(drops), "near": near, "max_kept": max_kept, "counters": counters,
              "demo_schema": demo_schema}
    return records, report


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Build pg_train.jsonl (transpiled Spider + PostgreSQL templates)")
    p.add_argument("--train-file", default=str(PROCESSED_DIR / "train_v2.jsonl"))
    p.add_argument("--valid-file", default=str(PROCESSED_DIR / "valid_v2.jsonl"))
    p.add_argument("--pg-test-file", default=str(PROCESSED_DIR / "pg_test.jsonl"),
                   help="read only for the overlap check and the DDL parity check")
    p.add_argument("--output", default=str(PROCESSED_DIR / "pg_train.jsonl"))
    p.add_argument("--pg-dsn", default=os.getenv("EVAL_PG_DSN", DEFAULT_PG_DSN))
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--template-valid-frac", type=float, default=0.10)
    return p.parse_args(argv)


def main(argv=None) -> dict:
    args = parse_args(argv)
    check_prompt_parity()
    for path in (args.train_file, args.valid_file):
        if not Path(path).exists():
            raise SystemExit(f"{path} not found -- run split_validation.py first")

    # ── Part A ──
    print("== Part A: Spider SQLite -> PostgreSQL transpile ==")
    all_tx = []
    for split, path in (("train", args.train_file), ("valid", args.valid_file)):
        src = read_jsonl(Path(path))
        tx, reasons, stats = transpile_records(src, split)
        all_tx += tx
        print(f"{Path(path).name}: {len(src)} records -> {len(tx)} kept "
              f"({100 * len(tx) / max(1, len(src)):.1f}%), {len(src) - len(tx)} dropped; "
              f"{stats['changed']} targets changed, "
              f"{stats['double_quoted_string_fixed']} \"string\" literals fixed")
        for reason, count in reasons.most_common(8):
            print(f"    dropped {count:>4}  {reason}")

    # ── Part B ──
    print("\n== Part B: PostgreSQL template examples ==")
    guard = PgTestGuard(Path(args.pg_test_file))
    conn = pg_connect(args.pg_dsn)
    try:
        templates, report = make_templates(conn, guard, args.seed, args.template_valid_frac)
    finally:
        conn.close()

    pg_test_ddl = split_user(read_jsonl(Path(args.pg_test_file))[0])[1]
    live_ddl = format_schema_as_ddl(report["demo_schema"])
    print(f"Demo DDL rendered from the live DB == pg_test.jsonl DDL: {live_ddl == pg_test_ddl}")
    if live_ddl != pg_test_ddl:
        raise SystemExit("demo schema DDL differs from pg_test.jsonl -- the training prompt would not "
                         "match inference; re-seed the demo DB or check schema_formatter")

    print(f"{report['templates']} templates -> {report['candidates']} candidates -> {report['kept']} kept")
    for reason, count in sorted(report["drops"].items()):
        print(f"    dropped {count:>4}  {reason}")
    print(f"pg_test overlap check ({len(guard.questions)} questions, rapidfuzz ratio >= {NEAR_DUP_RATIO} "
          f"or identical gold => dropped):")
    for ratio, q, closest in sorted(report["near"], reverse=True):
        print(f"    {ratio:5.1f}  {q!r}  ~  {closest!r}")
    ratio, q, closest = report["max_kept"]
    print(f"    highest similarity among KEPT questions: {ratio:.1f}  {q!r} ~ {closest!r}")
    exact_left = sum(_norm_q(r["question"]) in set(guard.norm) for r in templates)
    print(f"    kept questions identical to a pg_test question: {exact_left}")
    assert exact_left == 0

    cats = Counter(r["category"] for r in templates)
    views = Counter(r["schema_view"] for r in templates)
    for (schema, split), count in sorted(report["counters"].items()):
        print(f"    {DB_IDS[schema]:<16} {split:<5} {count}")
    print(f"    by category: {dict(sorted(cats.items()))}")
    print(f"    schema view: {dict(views)}")

    records = all_tx + templates
    data = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in records).encode("utf-8")
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    print(f"\npg_train.jsonl: {len(records)} records ({len(all_tx)} spider_transpiled, "
          f"{len(templates)} pg_template)  sha256 {hashlib.sha256(data).hexdigest()}")
    return {"transpiled": len(all_tx), "templates": len(templates)}


if __name__ == "__main__":
    main()
