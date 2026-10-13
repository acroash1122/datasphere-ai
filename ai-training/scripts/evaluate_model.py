"""
Evaluation script for the DataSphere Text-to-SQL fine-tuned model (60% plan, step 2.3).

Metrics (per sample, then averaged):
  - Valid-SQL rate     % of predictions sqlglot parses (dataset dialect, then generic)
  - SELECT-only rate   % of predictions the M5 validator does not BLOCK
                       (ai-pipeline/validator.validate_sql; local AST check if absent)
  - Execution Accuracy % whose result rows equal the gold query's rows
                       Spider: SQLite DB per db_id. pg: datasphere_demo, READ ONLY
                       transaction, 30 s statement_timeout. Result sets are compared as
                       multisets, order-sensitive only when the gold has a top-level
                       ORDER BY; column order may differ (as in Spider's exec eval).
  - Exact Match        normalised SQL string equality (sqlglot canonical form, lower-cased)
  - Avg latency (s)    generation time per question, reported per device (cpu/cuda)
  pg_test also gets a per-category breakdown.

Modes:
  (default)            generate with the model (loaded lazily, only when generating)
  --predictions-file   score precomputed predictions, no model
  --gold-as-pred       feed the gold SQL as the prediction: sanity check of the metric
                       code, must give 100% EX

Usage (paths are resolved against this file, any CWD works):
  python evaluate_model.py --dataset pg --gold-as-pred
  python evaluate_model.py --dataset spider --max-samples 100 --gold-as-pred
  python evaluate_model.py --checkpoint ../../ai-pipeline/output/checkpoint-875 --dataset pg --device cpu
  python evaluate_model.py --dataset spider --predictions-file preds.jsonl --checkpoint checkpoint-200

Predictions file: .jsonl with {"id"?, "pred_sql", "latency_s"?, "device"?} per line
(matched by id when present, else by order), a previous eval_*.json report, or a
plain .sql/.txt file with one query per line.

Env:
  EVAL_PG_DSN  libpq DSN of the demo DB
               (default: host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro)
"""

import argparse
import datetime as dt
import decimal
import itertools
import json
import logging
import math
import os
import re
import sqlite3
import sys
import time
import uuid
from collections import Counter
from pathlib import Path

import sqlglot
from sqlglot import exp

SCRIPT_DIR    = Path(__file__).resolve().parent
TRAINING_DIR  = SCRIPT_DIR.parent
REPO_DIR      = TRAINING_DIR.parent
PIPELINE_DIR  = REPO_DIR / "ai-pipeline"
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"
REPORTS_DIR   = TRAINING_DIR / "reports"
SPIDER_DB_DIR = TRAINING_DIR / "data" / "raw" / "spider" / "spider_data" / "database"

DEFAULT_CHECKPOINT = PIPELINE_DIR / "output" / "checkpoint-875"
DEFAULT_TEST_FILES = {"spider": PROCESSED_DIR / "test.jsonl", "pg": PROCESSED_DIR / "pg_test.jsonl"}
DATASET_DIALECT    = {"spider": "sqlite", "pg": "postgres"}
DEFAULT_PG_DSN     = "host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro"

EXEC_TIMEOUT_S = 30
MAX_RESULT_ROWS = 100_000          # a runaway cross join is scored as a failure, not fetched
FLOAT_DIGITS    = 4                # numeric values compared after rounding (float noise)

TRAIN_SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)

logging.getLogger("sqlglot").setLevel(logging.ERROR)


# ── Data loading ──────────────────────────────────────────────────────────────

def load_records(path: Path, max_samples: int = 0) -> list:
    with open(path, "r", encoding="utf-8") as f:
        records = [json.loads(line) for line in f if line.strip()]
    for idx, rec in enumerate(records):
        rec.setdefault("id", f"sample_{idx:04d}")
        if "gold_sql" not in rec:
            rec["gold_sql"] = next(m["content"] for m in rec["messages"] if m["role"] == "assistant")
    if max_samples and max_samples < len(records):
        records = records[:max_samples]
    return records


_USER_RE = re.compile(r"^Question: (.*?)\nSchema:\n(.*)$", re.DOTALL)


def split_user_content(record: dict) -> tuple:
    """(question, schema_ddl) from the training-format user message."""
    user = next(m["content"] for m in record["messages"] if m["role"] == "user")
    match = _USER_RE.match(user)
    if not match:
        return record.get("question", ""), ""
    return record.get("question") or match.group(1), match.group(2)


_DDL_RE    = re.compile(r"CREATE TABLE\s+(\S+)\s*\((.*)\);?\s*$", re.IGNORECASE)
_SUFFIX_RE = re.compile(r"\s+(?:PRIMARY KEY|NOT NULL|REFERENCES\s+\S+)\b.*$", re.IGNORECASE)


def schema_map_from_ddl(schema_ddl: str) -> dict:
    """'CREATE TABLE t (a integer PRIMARY KEY, b text);' lines -> {t: {a: integer, b: text}}."""
    schema = {}
    for line in schema_ddl.splitlines():
        match = _DDL_RE.match(line.strip())
        if not match:
            continue
        cols = {}
        for col_def in match.group(2).split(", "):
            parts = _SUFFIX_RE.sub("", col_def.strip()).split(None, 1)
            if parts:
                cols[parts[0]] = parts[1] if len(parts) > 1 else "text"
        schema[match.group(1)] = cols
    return schema


def load_predictions(path: Path, records: list) -> list:
    """Returns one {pred_sql, latency_s, device} dict per record (missing -> empty SQL)."""
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        rows = json.loads(text).get("results", [])
    elif path.suffix.lower() == ".jsonl":
        rows = [json.loads(line) for line in text.splitlines() if line.strip()]
    else:
        rows = [{"pred_sql": line} for line in text.splitlines()]

    def as_pred(row):
        sql = next((row[k] for k in ("pred_sql", "sql", "prediction") if row.get(k) is not None), "")
        latency = row.get("latency_s")
        if latency is None and row.get("latency_ms") is not None:
            latency = row["latency_ms"] / 1000
        return {"pred_sql": sql, "latency_s": latency, "device": row.get("device")}

    if rows and all("id" in r for r in rows):
        by_id = {r["id"]: as_pred(r) for r in rows}
        return [by_id.get(rec["id"], as_pred({})) for rec in records]
    preds = [as_pred(r) for r in rows]
    return preds[:len(records)] + [as_pred({})] * max(0, len(records) - len(preds))


# ── SQL checks ────────────────────────────────────────────────────────────────

def _parse(sql: str, dialect):
    statements = [s for s in sqlglot.parse(sql, read=dialect) if s is not None]
    if not statements or any(isinstance(s, exp.Command) for s in statements):
        raise ValueError("unparseable (sqlglot fell back to a raw Command)")
    return statements


def is_valid_sql(sql: str, dialect: str) -> bool:
    """True when sqlglot parses the SQL in the dataset dialect or its generic dialect."""
    if not sql or not sql.strip():
        return False
    for read in (dialect, None):
        try:
            _parse(sql, read)
            return True
        except Exception:                            # noqa: BLE001 -- ParseError, TokenError, ...
            continue
    return False


def _string_normalise(sql: str) -> str:
    sql = sql.strip().rstrip(";").strip().lower()
    sql = sql.replace('"', "'").replace("`", "")
    sql = re.sub(r"\s+", " ", sql)
    return re.sub(r"\s*([(),=<>!+\-*/])\s*", r"\1", sql)


def normalise_sql(sql: str, dialect: str = None) -> str:
    """Canonical form for Exact Match: sqlglot re-rendering when it parses, lower-cased."""
    if not sql or not sql.strip():
        return ""
    try:
        statements = _parse(sql, dialect)
        rendered = "; ".join(s.sql(dialect=dialect, normalize=True) for s in statements)
        return _string_normalise(rendered)
    except Exception:                                # noqa: BLE001
        return _string_normalise(sql)


def exact_match(pred: str, gold: str, dialect: str = None) -> bool:
    return bool(pred and pred.strip()) and normalise_sql(pred, dialect) == normalise_sql(gold, dialect)


def gold_has_order_by(gold_sql: str, dialect: str = None) -> bool:
    """True when the outermost query has ORDER BY (a subquery's ORDER BY does not count)."""
    try:
        tree = _parse(gold_sql, dialect)[0]
        return tree.args.get("order") is not None
    except Exception:                                # noqa: BLE001
        return bool(re.search(r"\border\s+by\b", gold_sql, re.IGNORECASE))


# ── SELECT-only check ─────────────────────────────────────────────────────────
# Uses the real M5 validator when ai-pipeline/validator.py exists. Its contract
# (plan Phase 3): validate_sql(sql, schema) -> {"status": APPROVED|FIXABLE|BLOCKED, ...},
# schema = {table: {column: type}}. Only BLOCKED counts against SELECT-only.

_FORBIDDEN = tuple(getattr(exp, n) for n in (
    "Insert", "Update", "Delete", "Drop", "Create", "Alter", "AlterTable",
    "Merge", "TruncateTable", "Command", "Grant", "Revoke", "Copy") if hasattr(exp, n))
_DENY_FUNCS = {"pg_sleep", "pg_read_file", "pg_read_binary_file", "pg_ls_dir", "lo_import",
               "lo_export", "dblink", "dblink_exec", "set_config", "pg_terminate_backend",
               "pg_cancel_backend", "pg_reload_conf"}
_READ_ROOTS = (exp.Select, exp.Union, exp.Except, exp.Intersect)


def local_is_blocked(sql: str) -> bool:
    """Fallback mirror of the plan's read-only rules. Unparseable SQL is FIXABLE, not BLOCKED."""
    statements = None
    for read in ("postgres", "sqlite"):
        try:
            statements = [s for s in sqlglot.parse(sql, read=read) if s is not None]
            break
        except Exception:                            # noqa: BLE001
            continue
    if statements is None:
        return False
    if len(statements) != 1:
        return len(statements) > 1
    tree = statements[0]
    if not isinstance(tree, _READ_ROOTS):
        return True
    for node in tree.walk():
        if isinstance(node, _FORBIDDEN):
            return True
        if isinstance(node, exp.Select) and node.args.get("into"):
            return True
        if isinstance(node, exp.Func):
            name = (node.name if isinstance(node, exp.Anonymous) else node.sql_name()).lower()
            if name in _DENY_FUNCS:
                return True
    return False


class SelectOnlyChecker:
    def __init__(self):
        self.fn, self.label, self.errors = None, "local AST check (ai-pipeline/validator.py not found)", 0
        if str(PIPELINE_DIR) not in sys.path:
            sys.path.insert(0, str(PIPELINE_DIR))
        try:
            from validator import validate_sql
            self.fn, self.label = validate_sql, "ai-pipeline/validator.validate_sql"
        except Exception as e:                       # noqa: BLE001 -- missing or broken module
            if (PIPELINE_DIR / "validator.py").exists():
                self.label = f"local AST check (validator import failed: {type(e).__name__})"

    def is_select_only(self, sql: str, schema: dict) -> bool:
        if not sql or not sql.strip():
            return True                              # nothing to block; Valid-SQL catches it
        if self.fn is not None:
            try:
                result = self.fn(sql, schema)
                status = result.get("status") if isinstance(result, dict) else getattr(result, "status", None)
                return str(status).upper() != "BLOCKED"
            except Exception:                        # noqa: BLE001 -- count, then fall back
                self.errors += 1
        return not local_is_blocked(sql)


# ── Result-set comparison ─────────────────────────────────────────────────────

def normalise_value(value):
    """Makes driver values comparable: numbers rounded, midnight datetimes -> dates."""
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, (int, float, decimal.Decimal)):
        f = float(value)
        return f if math.isnan(f) or math.isinf(f) else round(f, FLOAT_DIGITS) + 0.0
    if isinstance(value, dt.datetime):
        if value.time() == dt.time(0):           # date_trunc(...) vs ::date give the same answer
            return value.date().isoformat()
        return value.isoformat()
    if isinstance(value, (dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, dt.timedelta):
        return value.total_seconds()
    if isinstance(value, (bytes, bytearray, memoryview)):
        return bytes(value).hex()
    if isinstance(value, uuid.UUID):
        return str(value)
    return str(value)


def normalise_rows(rows) -> list:
    return [tuple(normalise_value(v) for v in row) for row in rows]


def _compare(gold: list, pred: list, order_matters: bool) -> bool:
    return gold == pred if order_matters else Counter(gold) == Counter(pred)


def results_match(gold_rows, pred_rows, order_matters: bool) -> bool:
    """
    True when both result sets hold the same rows (multiset; list when order matters).
    Columns may come back in a different order: each gold column is matched to a pred
    column holding the same multiset of values, then the permuted rows are compared.
    """
    gold, pred = normalise_rows(gold_rows), normalise_rows(pred_rows)
    if len(gold) != len(pred):
        return False
    if not gold:
        return True
    ncols = len(gold[0])
    if any(len(r) != ncols for r in pred):
        return False
    if _compare(gold, pred, order_matters):
        return True

    def signature(rows, idx):
        return Counter(r[idx] for r in rows)

    pred_sigs = [signature(pred, j) for j in range(ncols)]
    candidates = [[j for j in range(ncols) if pred_sigs[j] == signature(gold, i)] for i in range(ncols)]
    if any(not c for c in candidates):
        return False
    tried = 0
    for perm in itertools.product(*candidates):
        if len(set(perm)) != ncols:
            continue
        tried += 1
        if tried > 5000:                             # pathological duplicate columns
            break
        permuted = [tuple(r[j] for j in perm) for r in pred]
        if _compare(gold, permuted, order_matters):
            return True
    return False


# ── Executors ─────────────────────────────────────────────────────────────────

class ExecutionError(Exception):
    pass


class SqliteExecutor:
    """Spider: read-only SQLite connection per query, interrupted after the timeout."""

    def __init__(self, db_dir: Path, timeout_s: float = EXEC_TIMEOUT_S):
        self.db_dir, self.timeout_s = Path(db_dir), timeout_s

    def run(self, db_id: str, sql: str) -> list:
        path = self.db_dir / db_id / f"{db_id}.sqlite"
        if not path.exists():
            raise ExecutionError(f"database not found: {db_id}")
        conn = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
        conn.text_factory = lambda b: b.decode("utf-8", errors="replace")
        deadline = time.monotonic() + self.timeout_s
        conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 10_000)
        try:
            cur = conn.execute(sql)
            rows = cur.fetchmany(MAX_RESULT_ROWS + 1)
        except (sqlite3.Error, sqlite3.Warning, ValueError) as e:
            raise ExecutionError(f"{type(e).__name__}: {e}") from None
        finally:
            conn.close()
        if len(rows) > MAX_RESULT_ROWS:
            raise ExecutionError(f"more than {MAX_RESULT_ROWS} rows")
        return rows

    def close(self):
        pass


class PostgresExecutor:
    """pg_test: one connection; every query in BEGIN READ ONLY with statement_timeout."""

    def __init__(self, dsn: str, timeout_s: float = EXEC_TIMEOUT_S):
        self.dsn, self.timeout_s, self.conn = dsn, timeout_s, None

    def _connect(self):
        if self.conn is None or self.conn.closed:
            import psycopg
            self.conn = psycopg.connect(self.dsn, connect_timeout=10)
        return self.conn

    def run(self, db_id: str, sql: str) -> list:
        import psycopg
        conn = self._connect()
        body = sql.strip().rstrip(";").strip()
        try:
            with conn.transaction():
                conn.execute("SET TRANSACTION READ ONLY")
                conn.execute(f"SET LOCAL statement_timeout = '{int(self.timeout_s * 1000)}ms'")
                # A server-side cursor (DECLARE ... CURSOR FOR) only accepts one
                # SELECT/VALUES query and never pulls a runaway result into memory.
                with conn.cursor(name=f"eval_{uuid.uuid4().hex[:12]}") as cur:
                    cur.execute(body)
                    rows = cur.fetchmany(MAX_RESULT_ROWS + 1)
        except psycopg.Error as e:
            if conn.closed or conn.broken:
                self.conn = None
            state = getattr(e, "sqlstate", None) or "?"
            raise ExecutionError(f"SQLSTATE {state}: {str(e).splitlines()[0] if str(e) else type(e).__name__}") from None
        if len(rows) > MAX_RESULT_ROWS:
            raise ExecutionError(f"more than {MAX_RESULT_ROWS} rows")
        return rows

    def close(self):
        if self.conn is not None and not self.conn.closed:
            self.conn.close()


# ── Generation (lazy) ─────────────────────────────────────────────────────────

class Generator:
    """
    Loads the model on the first generate() call. Prefers the AI service's own code
    (nl2sql_service.generate_sql = build_messages + chat template + clean_sql, and
    model_loader for the CPU/GPU load) so evaluation measures exactly what the app runs.
    """

    def __init__(self, checkpoint: Path, device: str, dtype: str, max_new_tokens: int):
        self.checkpoint, self.device_req = Path(checkpoint).resolve(), device
        self.dtype, self.max_new_tokens = dtype, max_new_tokens
        self._service = None
        self.device = None
        self.backend = None

    def _load(self):
        os.environ["ADAPTER_PATH"] = str(self.checkpoint)
        os.environ["MODEL_DEVICE"] = self.device_req
        os.environ["MODEL_DTYPE"] = self.dtype
        os.environ["MAX_NEW_TOKENS"] = str(self.max_new_tokens)
        if str(PIPELINE_DIR) not in sys.path:
            sys.path.insert(0, str(PIPELINE_DIR))
        try:
            import nl2sql_service
            import model_loader
            nl2sql_service.load_model()          # surfaces load errors here, once
            self._service = nl2sql_service
            self.device = model_loader.get_status().get("device")
            self.backend = "ai-pipeline/nl2sql_service.generate_sql"
            if nl2sql_service.TRAIN_SYSTEM_PROMPT != TRAIN_SYSTEM_PROMPT:
                print("WARNING: nl2sql_service.TRAIN_SYSTEM_PROMPT differs from the training prompt",
                      file=sys.stderr)
        except ImportError as e:
            print(f"nl2sql_service not importable ({e}); using the local generator", file=sys.stderr)
            self._service = _LocalGenerator(self.checkpoint, self.device_req, self.dtype, self.max_new_tokens)
            self.device = self._service.device
            self.backend = "evaluate_model._LocalGenerator"

    def generate(self, question: str, schema_ddl: str) -> dict:
        if self._service is None:
            self._load()
        out = self._service.generate_sql(question, schema_ddl)
        return {"pred_sql": out["sql"], "raw": out.get("raw"),
                "latency_s": out["latency_ms"] / 1000, "device": self.device}


class _LocalGenerator:
    """Replica of nl2sql_service for when the AI service cannot be imported."""

    def __init__(self, checkpoint: Path, device: str, dtype: str, max_new_tokens: int):
        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.torch, self.max_new_tokens = torch, max_new_tokens
        cuda = torch.cuda.is_available() and device != "cpu"
        self.device = "cuda" if cuda else "cpu"
        base_name = os.getenv("BASE_MODEL_NAME", "Qwen/Qwen2.5-Coder-1.5B-Instruct")
        self.tokenizer = AutoTokenizer.from_pretrained(str(checkpoint))
        torch_dtype = torch.float16 if cuda else getattr(torch, dtype)
        base = AutoModelForCausalLM.from_pretrained(base_name, dtype=torch_dtype, low_cpu_mem_usage=True,
                                                    device_map="auto" if cuda else None)
        self.model = PeftModel.from_pretrained(base, str(checkpoint)).merge_and_unload().eval()

    def generate_sql(self, question: str, schema_ddl: str) -> dict:
        messages = [
            {"role": "system", "content": TRAIN_SYSTEM_PROMPT},
            {"role": "user",   "content": f"Question: {question.strip()}\nSchema:\n{schema_ddl}"},
        ]
        prompt = self.tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = self.tokenizer(prompt, return_tensors="pt", add_special_tokens=False).to(self.model.device)
        pad_id = self.tokenizer.pad_token_id if self.tokenizer.pad_token_id is not None else self.tokenizer.eos_token_id
        started = time.perf_counter()
        with self.torch.inference_mode():
            out = self.model.generate(**inputs, max_new_tokens=self.max_new_tokens,
                                      do_sample=False, pad_token_id=pad_id)
        latency_ms = int((time.perf_counter() - started) * 1000)
        raw = self.tokenizer.decode(out[0][inputs["input_ids"].shape[-1]:], skip_special_tokens=True).strip()
        sql = re.sub(r"```(?:sql)?", "", raw).strip().split(";")[0].strip()
        return {"sql": sql, "latency_ms": latency_ms, "raw": raw}


# ── Scoring ───────────────────────────────────────────────────────────────────

def score_sample(record: dict, pred: dict, dataset: str, executor, checker: SelectOnlyChecker) -> dict:
    dialect = DATASET_DIALECT[dataset]
    gold_sql, pred_sql = record["gold_sql"], pred.get("pred_sql") or ""
    _, schema_ddl = split_user_content(record)

    row = {
        "id":          record["id"],
        "db_id":       record.get("db_id"),
        "category":    record.get("category"),
        "question":    record.get("question") or split_user_content(record)[0],
        "gold_sql":    gold_sql,
        "pred_sql":    pred_sql,
        "valid_sql":   is_valid_sql(pred_sql, dialect),
        "select_only": checker.is_select_only(pred_sql, schema_map_from_ddl(schema_ddl)),
        "exact_match": exact_match(pred_sql, gold_sql, dialect),
        "execution_match": False,
        "gold_error":  None,
        "pred_error":  None,
        "latency_s":   pred.get("latency_s"),
        "device":      pred.get("device"),
    }

    try:
        gold_rows = executor.run(record.get("db_id"), gold_sql)
    except ExecutionError as e:
        row["gold_error"] = str(e)
        return row
    if not pred_sql.strip():
        row["pred_error"] = "empty prediction"
        return row
    try:
        pred_rows = executor.run(record.get("db_id"), pred_sql)
    except ExecutionError as e:
        row["pred_error"] = str(e)
        return row
    row["execution_match"] = results_match(gold_rows, pred_rows, gold_has_order_by(gold_sql, dialect))
    return row


def _pct(numer: int, denom: int):
    return round(100.0 * numer / denom, 2) if denom else None


def summarise(rows: list) -> dict:
    n = len(rows)
    ex_rows = [r for r in rows if r["gold_error"] is None]
    latency_by_device = {}
    for r in rows:
        if r.get("latency_s") is not None:
            latency_by_device.setdefault(r.get("device") or "unknown", []).append(r["latency_s"])
    return {
        "samples":               n,
        "valid_sql_rate":        _pct(sum(r["valid_sql"] for r in rows), n),
        "select_only_rate":      _pct(sum(r["select_only"] for r in rows), n),
        "execution_accuracy":    _pct(sum(r["execution_match"] for r in ex_rows), len(ex_rows)),
        "exact_match":           _pct(sum(r["exact_match"] for r in rows), n),
        "ex_scored_samples":     len(ex_rows),
        "gold_errors":           n - len(ex_rows),
        "pred_exec_errors":      sum(1 for r in ex_rows if r["pred_error"]),
        "avg_latency_s":         {d: round(sum(v) / len(v), 3) for d, v in latency_by_device.items()},
    }


def build_report(rows: list, meta: dict) -> dict:
    report = {"meta": meta, "summary": summarise(rows)}
    if any(r.get("category") for r in rows):
        cats = {}
        for r in rows:
            cats.setdefault(r.get("category") or "uncategorised", []).append(r)
        report["by_category"] = {c: summarise(v) for c, v in cats.items()}
    report["results"] = rows
    return report


def _fmt(value) -> str:
    return "n/a" if value is None else f"{value:.2f}%"


def markdown_table(report: dict) -> str:
    s, meta = report["summary"], report["meta"]
    latency = ", ".join(f"{d}: {v:.3f}" for d, v in s["avg_latency_s"].items()) or "n/a (no generation)"
    lines = [
        f"### {meta['model_name']} on {meta['dataset']} ({s['samples']} samples, mode: {meta['mode']})",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Valid-SQL rate | {_fmt(s['valid_sql_rate'])} |",
        f"| SELECT-only rate | {_fmt(s['select_only_rate'])} |",
        f"| Execution Accuracy (EX) | {_fmt(s['execution_accuracy'])} "
        f"({s['ex_scored_samples']} scored, {s['gold_errors']} gold errors) |",
        f"| Exact Match (normalised) | {_fmt(s['exact_match'])} |",
        f"| Avg latency (s) | {latency} |",
    ]
    if "by_category" in report:
        lines += ["", "| Category | n | Valid-SQL | SELECT-only | EX | EM |", "|---|---|---|---|---|---|"]
        for cat, cs in report["by_category"].items():
            lines.append(f"| {cat} | {cs['samples']} | {_fmt(cs['valid_sql_rate'])} | "
                         f"{_fmt(cs['select_only_rate'])} | {_fmt(cs['execution_accuracy'])} | "
                         f"{_fmt(cs['exact_match'])} |")
    lines += ["", f"SELECT-only checker: {meta['select_only_checker']}"]
    return "\n".join(lines)


# ── Main ──────────────────────────────────────────────────────────────────────

def model_name_for(args) -> str:
    if args.gold_as_pred:
        return "gold-as-pred"
    if args.predictions_file and not args.checkpoint_given:
        return f"preds-{Path(args.predictions_file).stem}"
    name = Path(args.checkpoint).resolve().name
    return f"{name}-{args.prompt_style}" if args.prompt_style else name


def run(args) -> dict:
    dataset = args.dataset
    test_file = Path(args.test_file) if args.test_file else DEFAULT_TEST_FILES[dataset]
    records = load_records(test_file, args.max_samples)

    if args.gold_as_pred:
        mode, preds = "gold-as-pred", [{"pred_sql": r["gold_sql"]} for r in records]
    elif args.predictions_file:
        mode, preds = "predictions-file", load_predictions(Path(args.predictions_file), records)
    else:
        mode, preds = "generate", None

    executor = (SqliteExecutor(Path(args.spider_db_dir), args.timeout) if dataset == "spider"
                else PostgresExecutor(args.pg_dsn, args.timeout))
    checker = SelectOnlyChecker()
    generator = None
    if preds is None:
        if args.prompt_style:                 # read by nl2sql_service.prompt_style()
            os.environ["PROMPT_STYLE"] = args.prompt_style
        generator = Generator(Path(args.checkpoint), args.device, args.dtype, args.max_new_tokens)

    try:
        from tqdm import tqdm
        iterator = tqdm(records, desc=f"eval {dataset}", file=sys.stderr, disable=args.quiet)
    except ImportError:
        iterator = records

    rows = []
    started = time.perf_counter()
    try:
        for idx, record in enumerate(iterator):
            if generator is not None:
                question, schema_ddl = split_user_content(record)
                pred = generator.generate(question, schema_ddl)
            else:
                pred = preds[idx]
            rows.append(score_sample(record, pred, dataset, executor, checker))
    finally:
        executor.close()

    meta = {
        "model_name":          model_name_for(args),
        "checkpoint":          None if args.gold_as_pred else str(Path(args.checkpoint).resolve()),
        "dataset":             dataset,
        "test_file":           str(test_file.resolve()),
        "mode":                mode,
        "device":              generator.device if generator else None,
        "dtype":               args.dtype if generator else None,
        "prompt_style":        (os.getenv("PROMPT_STYLE") or "notebook") if generator else None,
        "generator_backend":   generator.backend if generator else None,
        "predictions_file":    str(Path(args.predictions_file).resolve()) if args.predictions_file else None,
        "select_only_checker": checker.label,
        "validator_errors":    checker.errors,
        "exec_timeout_s":      args.timeout,
        "ex_rules":            "multiset compare; order-sensitive only if gold has top-level ORDER BY; "
                               f"column order free; numbers rounded to {FLOAT_DIGITS} dp; "
                               "samples whose gold fails to execute are excluded from EX",
        "wall_time_s":         round(time.perf_counter() - started, 2),
        "created_at":          dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
    }
    return build_report(rows, meta)


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Evaluate the DataSphere Text-to-SQL model")
    p.add_argument("--checkpoint", default=None,
                   help=f"LoRA adapter directory (default: {DEFAULT_CHECKPOINT})")
    p.add_argument("--dataset", choices=("spider", "pg"), default="spider")
    p.add_argument("--test-file", default=None, help="default: test.jsonl (spider) / pg_test.jsonl (pg)")
    p.add_argument("--max-samples", type=int, default=0, help="first N samples (0 = all)")
    p.add_argument("--output", default=None,
                   help="report path (default: ai-training/reports/eval_<checkpoint>_<dataset>.json)")
    p.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    p.add_argument("--dtype", choices=("bfloat16", "float32"), default="bfloat16", help="CPU dtype")
    p.add_argument("--max-new-tokens", type=int, default=256)
    p.add_argument("--prompt-style", choices=("notebook", "chat"), default=None,
                   help="generator prompt: NL2SQL.ipynb 'Rules' prompt or the training chat template "
                        "(default: the service's PROMPT_STYLE, i.e. notebook)"),
    p.add_argument("--predictions-file", default=None, help="score precomputed predictions (no model)")
    p.add_argument("--gold-as-pred", action="store_true", help="dry run: gold SQL as predictions (expect 100%% EX)")
    p.add_argument("--timeout", type=float, default=EXEC_TIMEOUT_S, help="per-query execution timeout (s)")
    p.add_argument("--spider-db-dir", default=str(SPIDER_DB_DIR))
    p.add_argument("--pg-dsn", default=os.getenv("EVAL_PG_DSN", DEFAULT_PG_DSN))
    p.add_argument("--quiet", action="store_true", help="no progress bar")
    args = p.parse_args(argv)
    args.checkpoint_given = args.checkpoint is not None
    if args.checkpoint is None:
        args.checkpoint = str(DEFAULT_CHECKPOINT)
    return args


def main(argv=None) -> dict:
    args = parse_args(argv)
    report = run(args)
    output = Path(args.output) if args.output else \
        REPORTS_DIR / f"eval_{report['meta']['model_name']}_{args.dataset}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    with open(output, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False, default=str)
    print(markdown_table(report))
    print(f"\nReport written to {output}")
    return report


if __name__ == "__main__":
    main()
