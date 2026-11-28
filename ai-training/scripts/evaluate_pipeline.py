"""
Full-pipeline evaluation on pg_test.jsonl (plan step 3.2 gate + prompt-style A/B).

Each question goes through the SAME code path as the live app:
  schema linker -> FK join planner -> Qwen generator (pruned schema) -> validator -> corrector (max 3)
The schema is extracted from the live demo DB in the backend's cached shape, and the
approved SQL is executed on datasphere_demo inside a READ ONLY transaction.

Reports per question: status (APPROVED/CLARIFY/BLOCKED/FAILED/ERROR), attempts,
FIXABLE->APPROVED recoveries, external calls, EX vs gold, latency.

Usage (from ai-training/scripts):
  python evaluate_pipeline.py --prompt-style notebook
  python evaluate_pipeline.py --prompt-style chat --max-samples 20
  python evaluate_pipeline.py --mock-generator          # gold SQL as model output (no model)
"""
import argparse
import asyncio
import datetime as dt
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from evaluate_model import (  # noqa: E402
    DEFAULT_CHECKPOINT, DEFAULT_PG_DSN, DEFAULT_TEST_FILES, PIPELINE_DIR, REPORTS_DIR,
    ExecutionError, PostgresExecutor, gold_has_order_by, load_records, results_match,
)

SCHEMA_SQL = """
SELECT c.table_name, c.column_name, c.data_type, c.is_nullable = 'YES' AS nullable
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
ORDER BY c.table_name, c.ordinal_position
"""

KEYS_SQL = """
SELECT con.contype, src.relname, a.attname, ref.relname, ra.attname
FROM pg_constraint con
JOIN pg_class src ON src.oid = con.conrelid
JOIN pg_namespace n ON n.oid = src.relnamespace AND n.nspname = 'public'
JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
LEFT JOIN pg_class ref ON ref.oid = con.confrelid
LEFT JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = con.confkey[k.ord]
WHERE con.contype IN ('p', 'f')
"""


def extract_schema_json(dsn: str) -> dict:
    """Backend cached-schema shape: {tables:[{name, columns:[{name,type,...}]}]}."""
    import psycopg
    with psycopg.connect(dsn, connect_timeout=10) as conn:
        cols = conn.execute(SCHEMA_SQL).fetchall()
        keys = conn.execute(KEYS_SQL).fetchall()
    pks = {(t, c) for kind, t, c, _, _ in keys if kind == "p"}
    fks = {(t, c): (rt, rc) for kind, t, c, rt, rc in keys if kind == "f"}
    tables = {}
    for table, col, dtype, nullable in cols:
        ref = fks.get((table, col))
        tables.setdefault(table, []).append({
            "name": col, "type": dtype, "nullable": nullable,
            "is_primary_key": (table, col) in pks, "is_foreign_key": ref is not None,
            "references_table": ref[0] if ref else None, "references_column": ref[1] if ref else None,
        })
    return {"tables": [{"name": t, "columns": c} for t, c in tables.items()]}


def install_mock_generator(records: list):
    """Dry run: the 'model' returns the gold SQL for the question it is asked."""
    from agents import generator_agent
    gold = {r["question"].strip(): r["gold_sql"] for r in records}

    def fake(question, schema_json, correction=None):
        return {"sql": gold.get(question.strip(), "SELECT 1"), "latency_ms": 0, "raw": "",
                "prompt_style": "mock", "repairs": []}
    generator_agent.generate_sql = fake


def score(record: dict, out: dict, executor) -> dict:
    attempts = out.get("attempts") or []
    statuses = [a.get("status") for a in attempts]
    row = {
        "id": record["id"], "category": record.get("category"), "question": record["question"],
        "gold_sql": record["gold_sql"], "status": out.get("status"), "sql": out.get("sql_query"),
        "attempts": len(attempts), "attempt_statuses": statuses,
        "recovered": out.get("status") == "APPROVED" and "FIXABLE" in statuses,
        "had_fixable": "FIXABLE" in statuses,
        "external_calls": out.get("external_calls", 0),
        "clarify_message": out.get("clarify_message"),
        "latency_s": round((out.get("timings") or {}).get("total_ms", 0) / 1000, 3),
        "execution_match": False, "pred_error": None,
    }
    if row["status"] == "APPROVED" and row["sql"]:
        try:
            gold_rows = executor.run("demo", record["gold_sql"])
            pred_rows = executor.run("demo", row["sql"])
            row["execution_match"] = results_match(gold_rows, pred_rows, gold_has_order_by(record["gold_sql"], "postgres"))
        except ExecutionError as e:
            row["pred_error"] = str(e)
    return row


def summarise(rows: list) -> dict:
    n = len(rows) or 1
    by_status = {}
    for r in rows:
        by_status[r["status"]] = by_status.get(r["status"], 0) + 1
    fixable = [r for r in rows if r["had_fixable"]]
    lat = [r["latency_s"] for r in rows if r["latency_s"]]
    return {
        "n": len(rows),
        "execution_accuracy": round(100 * sum(r["execution_match"] for r in rows) / n, 2),
        "approved_rate": round(100 * by_status.get("APPROVED", 0) / n, 2),
        "status_counts": by_status,
        "fixable_seen": len(fixable),
        "fixable_recovered": sum(r["recovered"] for r in fixable),
        "fixable_recovery_rate": round(100 * sum(r["recovered"] for r in fixable) / len(fixable), 2) if fixable else None,
        "external_calls_per_100": round(100 * sum(r["external_calls"] for r in rows) / n, 2),
        "avg_latency_s": round(sum(lat) / len(lat), 2) if lat else None,
    }


def markdown(report: dict) -> str:
    s, m = report["summary"], report["meta"]
    lines = [f"### Full pipeline on pg_test ({s['n']} questions, prompt style: {m['prompt_style']})", "",
             "| Metric | Value |", "|---|---|",
             f"| Execution Accuracy (end-to-end) | {s['execution_accuracy']}% |",
             f"| Approved by validator | {s['approved_rate']}% |",
             f"| Status counts | {s['status_counts']} |",
             f"| FIXABLE -> APPROVED within 3 attempts | {s['fixable_recovered']}/{s['fixable_seen']}"
             f" ({s['fixable_recovery_rate']}%) |",
             f"| External API calls per 100 questions | {s['external_calls_per_100']} |",
             f"| Avg latency per question (s) | {s['avg_latency_s']} ({m['device']}) |"]
    return "\n".join(lines)


async def run_all(records, schema_json, executor, quiet):
    from graph import run_pipeline
    rows = []
    for i, record in enumerate(records, 1):
        out = await run_pipeline(record["question"], schema_json)
        row = score(record, out, executor)
        rows.append(row)
        if not quiet:
            print(f"[{i}/{len(records)}] {row['status']:<8} EX={'Y' if row['execution_match'] else 'n'} "
                  f"{row['latency_s']:>6}s  {record['question']}", file=sys.stderr, flush=True)
    return rows


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--prompt-style", choices=("notebook", "chat"), default=None)
    p.add_argument("--checkpoint", default=str(DEFAULT_CHECKPOINT))
    p.add_argument("--test-file", default=str(DEFAULT_TEST_FILES["pg"]))
    p.add_argument("--max-samples", type=int, default=0)
    p.add_argument("--ids", help="comma-separated frozen question IDs for a focused regression run")
    p.add_argument("--pg-dsn", default=os.getenv("EVAL_PG_DSN", DEFAULT_PG_DSN))
    p.add_argument("--dtype", choices=("bfloat16", "float32"), default="bfloat16")
    p.add_argument("--mock-generator", action="store_true", help="gold SQL as model output (no model)")
    p.add_argument("--offline", action="store_true", help="use cached model files only; never contact Hugging Face")
    p.add_argument("--output", default=None)
    p.add_argument("--quiet", action="store_true")
    args = p.parse_args(argv)

    if args.prompt_style:
        os.environ["PROMPT_STYLE"] = args.prompt_style
    # Benchmarks are local-only, even when the caller's shell enables fallback.
    os.environ["LLM_FALLBACK"] = "off"
    if args.offline:
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["ADAPTER_PATH"] = str(Path(args.checkpoint).resolve())
    os.environ["MODEL_DTYPE"] = args.dtype
    if str(PIPELINE_DIR) not in sys.path:
        sys.path.insert(0, str(PIPELINE_DIR))

    records = load_records(Path(args.test_file), args.max_samples)
    if args.ids:
        wanted = {value.strip() for value in args.ids.split(',') if value.strip()}
        unknown = wanted - {r['id'] for r in records}
        if not wanted or unknown:
            p.error('Unknown or empty question IDs: ' + ', '.join(sorted(unknown)))
        records = [r for r in records if r['id'] in wanted]
    schema_json = extract_schema_json(args.pg_dsn)
    if args.mock_generator:
        install_mock_generator(records)
        device = "mock"
    else:
        import model_loader
        model_loader.load_model()
        device = model_loader.get_status().get("device")

    executor = PostgresExecutor(args.pg_dsn)
    started = time.perf_counter()
    try:
        rows = asyncio.run(run_all(records, schema_json, executor, args.quiet))
    finally:
        executor.close()

    style = "mock" if args.mock_generator else (os.getenv("PROMPT_STYLE") or "chat")
    report = {
        "meta": {"prompt_style": style, "checkpoint": os.environ["ADAPTER_PATH"], "device": device,
                 "test_file": str(Path(args.test_file).resolve()), "llm_fallback": os.getenv("LLM_FALLBACK"),
                 "selected_ids": [r['id'] for r in records] if args.ids else None,
                 "wall_time_s": round(time.perf_counter() - started, 1),
                 "created_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")},
        "summary": summarise(rows), "results": rows,
    }
    out = Path(args.output) if args.output else \
        REPORTS_DIR / f"pipeline_{Path(args.checkpoint).name}_{style}_pg.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    print(markdown(report))
    print(f"\nReport written to {out}")
    return report


if __name__ == "__main__":
    main()
