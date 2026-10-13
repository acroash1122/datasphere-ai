"""
Builds the two FROZEN held-out test sets for the DataSphere Text-to-SQL model
(60% plan, step 2.2). Neither file is ever trained on.

  data/processed/test.jsonl     Spider dev split (1,034 questions, SQLite DBs).
                                Comparable with published Text-to-SQL results.
  data/processed/pg_test.jsonl  50 hand-written questions on the seeded demo DB
                                (datasphere_demo) with gold PostgreSQL.

Record format (one JSON object per line):
  {"id", "source", "db_id", "question", "gold_sql", "messages": [system, user, assistant],
   "category" (pg only), "ambiguous": false (pg only)}
`messages` is byte-identical to the training layout of prepare_spider.py, so the
same file works with check_jsonl.py; evaluate_model.py only sends system + user.

Usage (paths are resolved against this file, any CWD works):
  python build_test_sets.py                 # build both sets (refuses to change frozen files)
  python build_test_sets.py --pg --verify   # build pg_test + run every gold query
  python build_test_sets.py --verify-only   # re-run the gold queries, write nothing
  python build_test_sets.py --check         # check files against FROZEN_TEST_SETS.sha256
  python build_test_sets.py --force         # deliberately re-freeze (changes the hashes!)

Env:
  EVAL_PG_DSN  libpq DSN of the demo DB
               (default: host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro)
"""

import argparse
import ast
import hashlib
import json
import os
import re
import sys
from pathlib import Path

SCRIPT_DIR    = Path(__file__).resolve().parent
TRAINING_DIR  = SCRIPT_DIR.parent
REPO_DIR      = TRAINING_DIR.parent
PIPELINE_DIR  = REPO_DIR / "ai-pipeline"
SPIDER_DIR    = TRAINING_DIR / "data" / "raw" / "spider" / "spider_data"
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"

TEST_FILE     = PROCESSED_DIR / "test.jsonl"
PG_TEST_FILE  = PROCESSED_DIR / "pg_test.jsonl"
MANIFEST_FILE = PROCESSED_DIR / "FROZEN_TEST_SETS.sha256"
FROZEN_FILES  = (TEST_FILE, PG_TEST_FILE)

DEFAULT_PG_DSN = "host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro"
PG_DB_ID       = "datasphere_demo"


# ── Training prompt format ────────────────────────────────────────────────────
# Copied (not imported) from prepare_spider.py: that script creates "../data/processed"
# relative to the CWD at import time. check_prompt_parity() proves the copy is
# byte-identical to prepare_spider.py and to the AI service's TRAIN_SYSTEM_PROMPT.

SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)


def build_user_content(question: str, schema_ddl: str) -> str:
    return f"Question: {question}\nSchema:\n{schema_ddl}"


def build_record_messages(question: str, schema_ddl: str, gold_sql: str) -> list:
    return [
        {"role": "system",    "content": SYSTEM_PROMPT},
        {"role": "user",      "content": build_user_content(question, schema_ddl)},
        {"role": "assistant", "content": gold_sql},
    ]


def build_schema_map(tables_json):
    """Spider tables.json -> {db_id: DDL}. Same rendering as prepare_spider.py."""
    schema_map = {}
    for db in tables_json:
        table_names  = db["table_names_original"]
        column_names = db["column_names_original"]
        column_types = db["column_types"]

        schema_lines = []
        for table_idx, table_name in enumerate(table_names):
            cols = []
            for col_idx, (col_table_idx, col_name) in enumerate(column_names):
                if col_table_idx == table_idx and col_name != "*":
                    cols.append(f"{col_name} {column_types[col_idx]}")
            schema_lines.append(f"CREATE TABLE {table_name} ({', '.join(cols)});")

        schema_map[db["db_id"]] = "\n".join(schema_lines)
    return schema_map


def _module_constant(path: Path, name: str):
    """Reads a module-level string constant without importing (executing) the module."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == name for t in node.targets):
            return ast.literal_eval(node.value)
    return None


def check_prompt_parity() -> list:
    """Returns a list of mismatch messages (empty = identical everywhere)."""
    problems = []
    sources = {
        "ai-training/scripts/prepare_spider.py": (SCRIPT_DIR / "prepare_spider.py", "SYSTEM_PROMPT"),
        "ai-pipeline/nl2sql_service.py":         (PIPELINE_DIR / "nl2sql_service.py", "TRAIN_SYSTEM_PROMPT"),
    }
    for label, (path, const) in sources.items():
        if not path.exists():
            continue
        value = _module_constant(path, const)
        if value != SYSTEM_PROMPT:
            problems.append(f"{label}:{const} differs from the test-set system prompt")
    return problems


# ── IO helpers ────────────────────────────────────────────────────────────────

def load_json(path: Path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def read_jsonl(path: Path) -> list:
    if not path.exists():
        return []
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def render_jsonl(items: list) -> bytes:
    return "".join(json.dumps(i, ensure_ascii=False) + "\n" for i in items).encode("utf-8")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_frozen(path: Path, data: bytes, force: bool) -> str:
    """Writes a frozen file. Refuses to change existing non-empty content without --force."""
    if path.exists() and path.stat().st_size > 0:
        old = path.read_bytes()
        if old == data:
            return "unchanged"
        if not force:
            raise SystemExit(
                f"REFUSED: {path.name} is frozen and the rebuilt content differs "
                f"(sha256 {sha256_bytes(old)[:12]}... -> {sha256_bytes(data)[:12]}...). "
                "Re-run with --force only if you really mean to re-freeze it, then "
                "re-run every evaluation."
            )
    path.write_bytes(data)
    return "written"


def write_manifest():
    lines = [f"{sha256_bytes(p.read_bytes())}  {p.name}" for p in FROZEN_FILES if p.exists()]
    MANIFEST_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


def check_manifest() -> bool:
    if not MANIFEST_FILE.exists():
        print(f"FAIL  {MANIFEST_FILE.name} not found")
        return False
    ok = True
    for line in MANIFEST_FILE.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, name = line.split(None, 1)
        path = PROCESSED_DIR / name.strip()
        actual = sha256_bytes(path.read_bytes()) if path.exists() else "missing"
        status = "OK  " if actual == digest else "FAIL"
        ok &= actual == digest
        print(f"{status}  {name.strip()}  {actual}")
    return ok


# ── Spider dev -> test.jsonl ──────────────────────────────────────────────────

_QUESTION_RE = re.compile(r"^Question: (.*?)\nSchema:\n", re.DOTALL)


def _question_of(record: dict) -> str:
    user = next((m["content"] for m in record.get("messages", []) if m["role"] == "user"), "")
    match = _QUESTION_RE.match(user)
    return match.group(1) if match else ""


def _user_of(record: dict) -> str:
    return next((m["content"] for m in record.get("messages", []) if m["role"] == "user"), "")


def build_spider_records() -> list:
    tables = load_json(SPIDER_DIR / "tables.json")
    dev    = load_json(SPIDER_DIR / "dev.json")
    schema_map = build_schema_map(tables)

    records = []
    for idx, item in enumerate(dev):
        question, gold_sql, db_id = item["question"], item["query"], item["db_id"]
        records.append({
            "id":       f"spider_dev_{idx:04d}",
            "source":   "spider_dev",
            "db_id":    db_id,
            "question": question,
            "gold_sql": gold_sql,
            "messages": build_record_messages(question, schema_map[db_id], gold_sql),
        })
    return records


def overlap_report(records: list) -> dict:
    """Counts test questions that also appear in the training-side splits."""
    test_q    = {_question_of(r) for r in records}
    test_user = {_user_of(r) for r in records}
    report = {}
    for name in ("train.jsonl", "valid.jsonl"):
        rows = read_jsonl(PROCESSED_DIR / name)
        q_hits    = sum(1 for r in rows if _question_of(r) in test_q)
        user_hits = sum(1 for r in rows if _user_of(r) in test_user)
        identical = (len(rows) == len(records) and all(
            r.get("messages") == t["messages"] for r, t in zip(rows, records)))
        report[name] = {
            "rows": len(rows),
            "question_text_overlap": q_hits,
            "question_plus_schema_overlap": user_hits,
            "identical_to_test": identical,
        }
    return report


# ── Demo DB -> pg_test.jsonl ──────────────────────────────────────────────────
# Categories: simple / aggregate / group / join / time / top-n / filter.
# Every question is written to be unambiguous (no clarification expected), so each
# record carries "ambiguous": false. Gold SQL is deterministic: top-n queries have
# tie-breakers, and ORDER BY is used only where the question implies an order
# (evaluate_model.py compares order-sensitively only when the gold has ORDER BY).

PG_QUESTIONS = [
    # ── simple
    ("simple", "How many customers are there?",
     "SELECT COUNT(*) AS customer_count FROM customers;"),
    ("simple", "How many products are there?",
     "SELECT COUNT(*) AS product_count FROM products;"),
    ("simple", "How many orders have been placed in total?",
     "SELECT COUNT(*) AS order_count FROM orders;"),
    ("simple", "List all product categories.",
     "SELECT DISTINCT category FROM products;"),
    ("simple", "List all the different cities our customers live in.",
     "SELECT DISTINCT city FROM customers;"),
    ("simple", "What are the possible order statuses?",
     "SELECT DISTINCT status FROM orders;"),
    ("simple", "Show the name and price of every product.",
     "SELECT name, price FROM products;"),

    # ── aggregate
    ("aggregate", "What is the total revenue from all orders?",
     "SELECT SUM(total) AS total_revenue FROM orders;"),
    ("aggregate", "What is the average order total?",
     "SELECT AVG(total) AS average_order_total FROM orders;"),
    ("aggregate", "What is the price of the most expensive product?",
     "SELECT MAX(price) AS max_price FROM products;"),
    ("aggregate", "What is the price of the cheapest product?",
     "SELECT MIN(price) AS min_price FROM products;"),
    ("aggregate", "How many items have been sold in total across all orders?",
     "SELECT SUM(quantity) AS items_sold FROM order_items;"),
    ("aggregate", "What is the total revenue from completed orders?",
     "SELECT SUM(total) AS completed_revenue FROM orders WHERE status = 'completed';"),
    ("aggregate", "How many distinct customers have placed at least one order?",
     "SELECT COUNT(DISTINCT customer_id) AS ordering_customers FROM orders;"),

    # ── group
    ("group", "What is the average order total by status?",
     "SELECT status, AVG(total) AS average_total FROM orders GROUP BY status;"),
    ("group", "How many customers are in each region?",
     "SELECT region, COUNT(*) AS customer_count FROM customers GROUP BY region;"),
    ("group", "How many products are in each category?",
     "SELECT category, COUNT(*) AS product_count FROM products GROUP BY category;"),
    ("group", "How many orders are there for each status?",
     "SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status;"),
    ("group", "What is the average product price per category?",
     "SELECT category, AVG(price) AS average_price FROM products GROUP BY category;"),
    ("group", "How many customers live in each city?",
     "SELECT city, COUNT(*) AS customer_count FROM customers GROUP BY city;"),
    ("group", "What is the total revenue for each order status?",
     "SELECT status, SUM(total) AS revenue FROM orders GROUP BY status;"),

    # ── join
    ("join", "What is the total revenue by region?",
     "SELECT c.region, SUM(o.total) AS revenue FROM orders o "
     "JOIN customers c ON c.id = o.customer_id GROUP BY c.region;"),
    ("join", "What share of orders includes each product category, as a percentage?",
     "SELECT p.category, ROUND(100.0 * COUNT(DISTINCT oi.order_id) / "
     "(SELECT COUNT(*) FROM orders), 1) AS share_of_orders_pct FROM order_items oi "
     "JOIN products p ON p.id = oi.product_id GROUP BY p.category;"),
    ("join", "What is the total sales amount for each product category?",
     "SELECT p.category, SUM(oi.quantity * oi.unit_price) AS sales FROM order_items oi "
     "JOIN products p ON p.id = oi.product_id GROUP BY p.category;"),
    ("join", "What total quantity has been sold of each product?",
     "SELECT p.name, SUM(oi.quantity) AS quantity_sold FROM order_items oi "
     "JOIN products p ON p.id = oi.product_id GROUP BY p.id, p.name;"),
    ("join", "How many orders were placed by customers in each city?",
     "SELECT c.city, COUNT(o.id) AS order_count FROM orders o "
     "JOIN customers c ON c.id = o.customer_id GROUP BY c.city;"),
    ("join", "What is the average order total in each region?",
     "SELECT c.region, AVG(o.total) AS average_total FROM orders o "
     "JOIN customers c ON c.id = o.customer_id GROUP BY c.region;"),
    ("join", "Show the order id, order date and customer name of every order with a total above 1000.",
     "SELECT o.id, o.order_date, c.name FROM orders o "
     "JOIN customers c ON c.id = o.customer_id WHERE o.total > 1000;"),

    # ── time
    ("time", "Show the monthly revenue in 2025.",
     "SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue "
     "FROM orders WHERE order_date >= DATE '2025-01-01' AND order_date < DATE '2026-01-01' "
     "GROUP BY 1 ORDER BY 1;"),
    ("time", "How many orders were placed each month in 2024?",
     "SELECT date_trunc('month', order_date)::date AS month, COUNT(*) AS order_count "
     "FROM orders WHERE order_date >= DATE '2024-01-01' AND order_date < DATE '2025-01-01' "
     "GROUP BY 1 ORDER BY 1;"),
    ("time", "What was the total revenue in each year?",
     "SELECT EXTRACT(YEAR FROM order_date)::int AS year, SUM(total) AS revenue "
     "FROM orders GROUP BY 1 ORDER BY 1;"),
    ("time", "How many orders were placed in December 2025?",
     "SELECT COUNT(*) AS order_count FROM orders "
     "WHERE order_date >= DATE '2025-12-01' AND order_date < DATE '2026-01-01';"),
    ("time", "How many new customers signed up in each year?",
     "SELECT EXTRACT(YEAR FROM created_at)::int AS year, COUNT(*) AS new_customers "
     "FROM customers GROUP BY 1 ORDER BY 1;"),
    ("time", "What was the revenue in each quarter of 2025?",
     "SELECT EXTRACT(QUARTER FROM order_date)::int AS quarter, SUM(total) AS revenue "
     "FROM orders WHERE order_date >= DATE '2025-01-01' AND order_date < DATE '2026-01-01' "
     "GROUP BY 1 ORDER BY 1;"),
    ("time", "What was the total revenue in the first half of 2024 (January to June)?",
     "SELECT SUM(total) AS revenue FROM orders "
     "WHERE order_date >= DATE '2024-01-01' AND order_date < DATE '2024-07-01';"),

    # ── top-n
    ("top-n", "Who are the top 5 customers by total spend?",
     "SELECT c.name, SUM(o.total) AS total_spend FROM orders o "
     "JOIN customers c ON c.id = o.customer_id GROUP BY c.id, c.name "
     "ORDER BY total_spend DESC, c.id LIMIT 5;"),
    ("top-n", "What are the top 3 best-selling products by quantity sold?",
     "SELECT p.name, SUM(oi.quantity) AS quantity_sold FROM order_items oi "
     "JOIN products p ON p.id = oi.product_id GROUP BY p.id, p.name "
     "ORDER BY quantity_sold DESC, p.id LIMIT 3;"),
    ("top-n", "List the 5 most expensive products with their prices.",
     "SELECT name, price FROM products ORDER BY price DESC, id LIMIT 5;"),
    ("top-n", "Which 3 cities have the most customers?",
     "SELECT city, COUNT(*) AS customer_count FROM customers GROUP BY city "
     "ORDER BY customer_count DESC, city LIMIT 3;"),
    ("top-n", "Which month of 2025 had the highest revenue?",
     "SELECT date_trunc('month', order_date)::date AS month, SUM(total) AS revenue "
     "FROM orders WHERE order_date >= DATE '2025-01-01' AND order_date < DATE '2026-01-01' "
     "GROUP BY 1 ORDER BY revenue DESC LIMIT 1;"),
    ("top-n", "Show the 5 largest orders by total, with their id and total.",
     "SELECT id, total FROM orders ORDER BY total DESC, id LIMIT 5;"),
    ("top-n", "Which product category brings in the most sales revenue?",
     "SELECT p.category, SUM(oi.quantity * oi.unit_price) AS sales FROM order_items oi "
     "JOIN products p ON p.id = oi.product_id GROUP BY p.category "
     "ORDER BY sales DESC LIMIT 1;"),

    # ── filter
    ("filter", "List the names and emails of customers who live in Lahore.",
     "SELECT name, email FROM customers WHERE city = 'Lahore';"),
    ("filter", "Which Electronics products cost more than 100?",
     "SELECT name, price FROM products WHERE category = 'Electronics' AND price > 100;"),
    ("filter", "How many orders were cancelled?",
     "SELECT COUNT(*) AS cancelled_orders FROM orders WHERE status = 'cancelled';"),
    ("filter", "Show the id, order date and total of all pending orders.",
     "SELECT id, order_date, total FROM orders WHERE status = 'pending';"),
    ("filter", "Which products cost less than 20?",
     "SELECT name, price FROM products WHERE price < 20;"),
    ("filter", "Which customers have never placed an order?",
     "SELECT c.name, c.email FROM customers c "
     "WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);"),
    ("filter", "Show the id, date and total of orders with a total above 1000.",
     "SELECT id, order_date, total FROM orders WHERE total > 1000;"),
    ("filter", "Which customers from the West region signed up during 2024?",
     "SELECT name, email FROM customers WHERE region = 'West' "
     "AND created_at >= TIMESTAMPTZ '2024-01-01' AND created_at < TIMESTAMPTZ '2025-01-01';"),
]


# Same shape as backend/src/services/schemaExtractor.js (column types come from
# information_schema.columns.data_type). Keys come from pg_catalog because
# information_schema.table_constraints hides constraints from a SELECT-only role
# such as datasphere_ro (it lists only tables the user owns or can do more than SELECT on).
_PG_COLUMNS_SQL = """
    SELECT c.table_name, c.column_name, c.data_type, c.is_nullable
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name, c.ordinal_position
"""
_PG_KEYS_SQL = """
    SELECT rel.relname AS table_name, att.attname AS column_name, con.contype,
           frel.relname AS ref_table, fatt.attname AS ref_column
    FROM pg_constraint con
    JOIN pg_class rel       ON rel.oid = con.conrelid
    JOIN pg_namespace ns    ON ns.oid = rel.relnamespace
    CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute att   ON att.attrelid = con.conrelid AND att.attnum = k.attnum
    LEFT JOIN pg_class frel ON frel.oid = con.confrelid
    LEFT JOIN pg_attribute fatt
           ON fatt.attrelid = con.confrelid AND fatt.attnum = con.confkey[k.ord]
    WHERE ns.nspname = 'public' AND con.contype IN ('p', 'f')
"""


def pg_connect(dsn: str):
    import psycopg
    return psycopg.connect(dsn, connect_timeout=10)


def fetch_pg_schema(conn) -> dict:
    """Cached-backend-shaped schema_json of the demo DB."""
    keys = {}
    for table, column, contype, ref_table, ref_column in conn.execute(_PG_KEYS_SQL).fetchall():
        entry = keys.setdefault((table, column), {})
        if contype == "p":
            entry["pk"] = True
        else:
            entry["fk"] = (ref_table, ref_column)

    tables = {}
    for table, column, data_type, is_nullable in conn.execute(_PG_COLUMNS_SQL).fetchall():
        key = keys.get((table, column), {})
        ref_table, ref_column = key.get("fk", (None, None))
        tables.setdefault(table, []).append({
            "name":              column,
            "type":              data_type,
            "nullable":          is_nullable == "YES",
            "is_primary_key":    bool(key.get("pk")),
            "is_foreign_key":    "fk" in key,
            "references_table":  ref_table,
            "references_column": ref_column,
        })
    conn.rollback()
    return {"tables": [{"name": n, "columns": c} for n, c in tables.items()]}


def format_schema_as_ddl(schema_json: dict) -> str:
    """The AI service's renderer, so the test prompt equals what the app sends."""
    if str(PIPELINE_DIR) not in sys.path:
        sys.path.insert(0, str(PIPELINE_DIR))
    from utils.schema_formatter import format_schema_as_ddl as render
    return render(schema_json)


def build_pg_records(schema_ddl: str) -> list:
    records = []
    for idx, (category, question, gold_sql) in enumerate(PG_QUESTIONS, start=1):
        records.append({
            "id":        f"pg_{idx:03d}",
            "source":    "pg_demo",
            "db_id":     PG_DB_ID,
            "category":  category,
            "ambiguous": False,
            "question":  question,
            "gold_sql":  gold_sql,
            "messages":  build_record_messages(question, schema_ddl, gold_sql),
        })
    return records


def verify_pg_gold(conn, records: list) -> bool:
    """Runs every gold query READ ONLY with a 30 s timeout; each must return > 0 rows."""
    ok_count = 0
    for rec in records:
        try:
            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                conn.execute("SET LOCAL statement_timeout = '30s'")
                rows = conn.execute(rec["gold_sql"]).fetchall()
            status = "PASS" if rows else "FAIL"
            detail = f"{len(rows)} rows"
        except Exception as e:                       # noqa: BLE001 -- report every failure
            rows, status, detail = [], "FAIL", f"{type(e).__name__}: {str(e).splitlines()[0]}"
        ok_count += status == "PASS"
        print(f"{status}  {rec['id']}  {rec['category']:<9}  {detail:<10}  {rec['question']}")
    print(f"{'PASS' if ok_count == len(records) else 'FAIL'}: "
          f"{ok_count}/{len(records)} gold queries returned rows")
    return ok_count == len(records)


# ── Entry point ───────────────────────────────────────────────────────────────

def parse_args():
    p = argparse.ArgumentParser(description="Build the frozen DataSphere test sets")
    p.add_argument("--spider", action="store_true", help="build test.jsonl (Spider dev)")
    p.add_argument("--pg", action="store_true", help="build pg_test.jsonl (demo DB)")
    p.add_argument("--verify", action="store_true", help="run every pg gold query after building")
    p.add_argument("--verify-only", action="store_true", help="run the pg gold queries from the existing file")
    p.add_argument("--check", action="store_true", help="check files against the sha256 manifest")
    p.add_argument("--force", action="store_true", help="overwrite frozen files whose content changed")
    p.add_argument("--pg-dsn", default=os.getenv("EVAL_PG_DSN", DEFAULT_PG_DSN))
    return p.parse_args()


def main():
    args = parse_args()

    if args.check:
        sys.exit(0 if check_manifest() else 1)

    if args.verify_only:
        with pg_connect(args.pg_dsn) as conn:
            sys.exit(0 if verify_pg_gold(conn, read_jsonl(PG_TEST_FILE)) else 1)

    problems = check_prompt_parity()
    if problems:
        raise SystemExit("System prompt drift: " + "; ".join(problems))
    print("Prompt parity: system prompt identical to prepare_spider.py and nl2sql_service.py")

    build_spider = args.spider or not args.pg
    build_pg     = args.pg or not args.spider
    ok = True

    if build_spider:
        records = build_spider_records()
        state = write_frozen(TEST_FILE, render_jsonl(records), args.force)
        print(f"test.jsonl: {len(records)} Spider dev records ({state})")
        for name, info in overlap_report(records).items():
            print(f"  overlap with {name:<12} rows={info['rows']:<5} "
                  f"question_text={info['question_text_overlap']:<5} "
                  f"question+schema={info['question_plus_schema_overlap']:<5} "
                  f"identical_file={info['identical_to_test']}")

    if build_pg:
        with pg_connect(args.pg_dsn) as conn:
            schema_ddl = format_schema_as_ddl(fetch_pg_schema(conn))
            records = build_pg_records(schema_ddl)
            if args.verify:
                ok = verify_pg_gold(conn, records)
        if not ok:
            raise SystemExit("Not writing pg_test.jsonl: some gold queries failed")
        state = write_frozen(PG_TEST_FILE, render_jsonl(records), args.force)
        cats = {}
        for r in records:
            cats[r["category"]] = cats.get(r["category"], 0) + 1
        print(f"pg_test.jsonl: {len(records)} records ({state}); categories {cats}")
        print("Schema DDL:\n" + schema_ddl)

    write_manifest()
    print(f"Manifest: {MANIFEST_FILE.name}")
    check_manifest()


if __name__ == "__main__":
    main()
