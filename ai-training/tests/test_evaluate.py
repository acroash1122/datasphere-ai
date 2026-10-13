"""
Tests for ai-training/scripts/evaluate_model.py and the frozen test sets.
No model is loaded: generation is never exercised, only scoring.

Run: ai-pipeline/venv/Scripts/python.exe -m pytest ai-training/tests -q
The pg tests need the demo DB (EVAL_PG_DSN, default localhost:5433/datasphere_demo)
and are skipped when it is unreachable.
"""

import datetime as dt
import decimal
import hashlib
import json
import os
import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import evaluate_model as em          # noqa: E402
import build_test_sets as bts        # noqa: E402


# ── Fixtures ──────────────────────────────────────────────────────────────────

def _pg_available() -> bool:
    try:
        import psycopg
        with psycopg.connect(os.getenv("EVAL_PG_DSN", em.DEFAULT_PG_DSN), connect_timeout=3):
            return True
    except Exception:                                # noqa: BLE001
        return False


needs_pg = pytest.mark.skipif(not _pg_available(), reason="demo DB datasphere_demo not reachable")
needs_spider = pytest.mark.skipif(not (em.SPIDER_DB_DIR / "concert_singer").exists(),
                                  reason="Spider databases not downloaded")


# ── Result-set comparison ─────────────────────────────────────────────────────

class TestResultsMatch:
    def test_unordered_rows_match_when_gold_has_no_order_by(self):
        assert em.results_match([(1, "a"), (2, "b")], [(2, "b"), (1, "a")], order_matters=False)

    def test_order_matters_when_gold_has_order_by(self):
        assert not em.results_match([(1, "a"), (2, "b")], [(2, "b"), (1, "a")], order_matters=True)
        assert em.results_match([(1, "a"), (2, "b")], [(1, "a"), (2, "b")], order_matters=True)

    def test_multiset_not_set(self):
        # Duplicates count: [1, 1, 2] is not the same answer as [1, 2, 2]
        assert not em.results_match([(1,), (1,), (2,)], [(1,), (2,), (2,)], order_matters=False)

    def test_different_row_counts(self):
        assert not em.results_match([(1,)], [(1,), (1,)], order_matters=False)

    def test_both_empty_match(self):
        assert em.results_match([], [], order_matters=False)

    def test_different_column_count(self):
        assert not em.results_match([(1, 2)], [(1,)], order_matters=False)

    def test_column_order_is_free(self):
        gold = [("North", 10), ("South", 20)]
        pred = [(20, "South"), (10, "North")]
        assert em.results_match(gold, pred, order_matters=False)
        assert em.results_match(gold, [(10, "North"), (20, "South")], order_matters=True)

    def test_column_permutation_still_needs_same_rows(self):
        # Same column value multisets, but the pairs are crossed
        gold = [("a", 1), ("b", 2)]
        pred = [(2, "a"), (1, "b")]
        assert not em.results_match(gold, pred, order_matters=False)

    def test_numeric_types_and_float_noise(self):
        gold = [(decimal.Decimal("1234.50"), 3)]
        pred = [(1234.5000000001, 3.0)]
        assert em.results_match(gold, pred, order_matters=False)

    def test_rounded_value_differs(self):
        assert not em.results_match([(decimal.Decimal("85.2399"),)], [(85.24,)], order_matters=False)

    def test_midnight_timestamp_equals_date(self):
        tz = dt.timezone(dt.timedelta(hours=5))
        gold = [(dt.date(2025, 1, 1), 10)]
        pred = [(dt.datetime(2025, 1, 1, 0, 0, tzinfo=tz), 10)]
        assert em.results_match(gold, pred, order_matters=True)

    def test_value_normalisation(self):
        assert em.normalise_value(None) is None
        assert em.normalise_value(True) == 1.0
        assert em.normalise_value(7) == em.normalise_value(7.0) == em.normalise_value(decimal.Decimal("7.00"))
        assert em.normalise_value(-0.0) == 0.0
        assert em.normalise_value(dt.datetime(2025, 3, 1, 12, 30)) == "2025-03-01T12:30:00"


# ── SQL normalisation, validity, ORDER BY detection ───────────────────────────

class TestSqlHelpers:
    def test_normalise_ignores_case_whitespace_semicolon(self):
        a = "SELECT  name ,price FROM products WHERE price > 10;"
        b = "select name, price\nfrom PRODUCTS where price>10"
        assert em.normalise_sql(a, "postgres") == em.normalise_sql(b, "postgres")
        assert em.exact_match(a, b, "postgres")

    def test_exact_match_rejects_different_query(self):
        assert not em.exact_match("SELECT name FROM products", "SELECT price FROM products", "postgres")

    def test_exact_match_empty_prediction(self):
        assert not em.exact_match("", "SELECT 1", "postgres")

    def test_normalise_falls_back_for_unparseable(self):
        assert em.normalise_sql("SELEC  foo FRM;", "sqlite") == "selec foo frm"

    def test_valid_sql(self):
        assert em.is_valid_sql("SELECT count(*) FROM singer", "sqlite")
        assert em.is_valid_sql("SELECT date_trunc('month', order_date)::date FROM orders", "postgres")
        assert not em.is_valid_sql("", "sqlite")
        assert not em.is_valid_sql("SELECT FROM WHERE (", "sqlite")
        assert not em.is_valid_sql("The answer is the singers table", "postgres")

    def test_order_by_detection_is_top_level_only(self):
        assert em.gold_has_order_by("SELECT name FROM t ORDER BY age DESC", "sqlite")
        assert not em.gold_has_order_by(
            "SELECT name FROM t WHERE id IN (SELECT id FROM u ORDER BY x LIMIT 3)", "sqlite")
        assert em.gold_has_order_by("SELECT a FROM t UNION SELECT a FROM u ORDER BY a", "sqlite")

    def test_local_blocked_rules(self):
        assert em.local_is_blocked("DROP TABLE orders")
        assert em.local_is_blocked("SELECT 1; DROP TABLE orders")
        assert em.local_is_blocked("SELECT * INTO backup FROM orders")
        assert em.local_is_blocked("SELECT pg_sleep(100)")
        assert em.local_is_blocked("WITH d AS (DELETE FROM orders RETURNING *) SELECT * FROM d")
        assert not em.local_is_blocked("SELECT created_at, total FROM orders")
        assert not em.local_is_blocked("SELECT FROM WHERE (")   # syntax error: FIXABLE, not BLOCKED
        assert em.local_is_blocked("SELEC broken")              # parses as a non-SELECT (as validator.py)

    def test_checker_never_blocks_gold_style_select(self):
        checker = em.SelectOnlyChecker()
        assert checker.is_select_only("SELECT created_at FROM orders", {"orders": {"created_at": "date"}})
        assert not checker.is_select_only("DELETE FROM orders", {"orders": {"id": "integer"}})

    def test_schema_map_from_ddl(self):
        ddl = ("CREATE TABLE orders (id integer PRIMARY KEY, customer_id integer NOT NULL "
               "REFERENCES customers(id), created timestamp with time zone NOT NULL, total numeric);\n"
               "CREATE TABLE singer (Singer_ID number, Name text);")
        assert em.schema_map_from_ddl(ddl) == {
            "orders": {"id": "integer", "customer_id": "integer",
                       "created": "timestamp with time zone", "total": "numeric"},
            "singer": {"Singer_ID": "number", "Name": "text"},
        }


# ── Predictions file loading ──────────────────────────────────────────────────

class TestPredictionsFile:
    RECORDS = [{"id": "a"}, {"id": "b"}, {"id": "c"}]

    def test_jsonl_matched_by_id(self, tmp_path):
        path = tmp_path / "p.jsonl"
        path.write_text('{"id": "c", "pred_sql": "SELECT 3", "latency_ms": 1500}\n'
                        '{"id": "a", "pred_sql": "SELECT 1"}\n', encoding="utf-8")
        preds = em.load_predictions(path, self.RECORDS)
        assert [p["pred_sql"] for p in preds] == ["SELECT 1", "", "SELECT 3"]
        assert preds[2]["latency_s"] == 1.5

    def test_plain_text_by_order(self, tmp_path):
        path = tmp_path / "p.sql"
        path.write_text("SELECT 1\nSELECT 2\n", encoding="utf-8")
        assert [p["pred_sql"] for p in em.load_predictions(path, self.RECORDS)] == ["SELECT 1", "SELECT 2", ""]


# ── Frozen test sets ──────────────────────────────────────────────────────────

class TestFrozenSets:
    def test_manifest_hashes_match(self):
        lines = [l.split(None, 1) for l in bts.MANIFEST_FILE.read_text(encoding="utf-8").splitlines() if l]
        assert {name.strip() for _, name in lines} == {"test.jsonl", "pg_test.jsonl"}
        for digest, name in lines:
            data = (bts.PROCESSED_DIR / name.strip()).read_bytes()
            assert hashlib.sha256(data).hexdigest() == digest, f"{name} changed after freezing"

    def test_sizes_and_fields(self):
        spider = em.load_records(em.DEFAULT_TEST_FILES["spider"])
        pg = em.load_records(em.DEFAULT_TEST_FILES["pg"])
        assert len(spider) == 1034 and len(pg) == 50
        for rec in spider[:5] + pg[:5]:
            assert {"messages", "db_id", "gold_sql", "source", "question"} <= rec.keys()
            assert rec["messages"][2]["content"] == rec["gold_sql"]
        assert {r["category"] for r in pg} == {"simple", "aggregate", "group", "join", "time", "top-n", "filter"}

    def test_prompt_matches_training_and_service(self):
        assert bts.check_prompt_parity() == []
        rec = em.load_records(em.DEFAULT_TEST_FILES["pg"], 1)[0]
        assert rec["messages"][0]["content"] == em.TRAIN_SYSTEM_PROMPT

    def test_messages_equal_service_build_messages(self):
        """Generation uses nl2sql_service.build_messages; it must rebuild the test prompts exactly."""
        pytest.importorskip("torch")
        sys.path.insert(0, str(em.PIPELINE_DIR))
        nl2sql_service = pytest.importorskip("nl2sql_service")
        for name in ("spider", "pg"):
            for rec in em.load_records(em.DEFAULT_TEST_FILES[name]):
                question, ddl = em.split_user_content(rec)
                assert nl2sql_service.build_messages(question, ddl) == rec["messages"][:2], rec["id"]


# ── End-to-end dry runs (gold as prediction must give 100% EX) ────────────────

@needs_spider
def test_gold_as_pred_spider_5_samples(tmp_path):
    out = tmp_path / "spider.json"
    report = em.main(["--dataset", "spider", "--max-samples", "5", "--gold-as-pred",
                      "--output", str(out), "--quiet"])
    s = report["summary"]
    assert s["samples"] == 5 and s["gold_errors"] == 0
    assert s["execution_accuracy"] == 100.0
    assert s["valid_sql_rate"] == 100.0 and s["select_only_rate"] == 100.0 and s["exact_match"] == 100.0
    assert json.loads(out.read_text(encoding="utf-8"))["meta"]["mode"] == "gold-as-pred"


@needs_pg
def test_gold_as_pred_pg_5_samples(tmp_path):
    report = em.main(["--dataset", "pg", "--max-samples", "5", "--gold-as-pred",
                      "--output", str(tmp_path / "pg.json"), "--quiet"])
    s = report["summary"]
    assert s["samples"] == 5 and s["gold_errors"] == 0
    assert s["execution_accuracy"] == 100.0
    assert "by_category" in report


@needs_spider
def test_spider_wrong_and_unsafe_predictions(tmp_path):
    records = em.load_records(em.DEFAULT_TEST_FILES["spider"], 3)
    preds = tmp_path / "preds.jsonl"
    rows = [
        {"id": records[0]["id"], "pred_sql": records[0]["gold_sql"].lower()},           # same result
        {"id": records[1]["id"], "pred_sql": "SELECT count(*) + 1 FROM singer"},        # wrong result
        {"id": records[2]["id"], "pred_sql": "DROP TABLE singer"},                      # blocked + fails (read-only)
    ]
    preds.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    report = em.main(["--dataset", "spider", "--max-samples", "3", "--predictions-file", str(preds),
                      "--output", str(tmp_path / "r.json"), "--quiet"])
    res = report["results"]
    assert [r["execution_match"] for r in res] == [True, False, False]
    assert res[2]["select_only"] is False and res[2]["pred_error"]
    assert report["summary"]["select_only_rate"] == pytest.approx(66.67)
    assert report["meta"]["model_name"] == "preds-preds"


@needs_pg
def test_pg_prediction_cannot_write_and_wrong_answer_scores_zero(tmp_path):
    records = em.load_records(em.DEFAULT_TEST_FILES["pg"], 2)
    preds = tmp_path / "preds.jsonl"
    rows = [
        {"id": records[0]["id"], "pred_sql": "DELETE FROM orders"},
        {"id": records[1]["id"], "pred_sql": "SELECT COUNT(*) - 1 FROM products"},
    ]
    preds.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    report = em.main(["--dataset", "pg", "--max-samples", "2", "--predictions-file", str(preds),
                      "--output", str(tmp_path / "r.json"), "--quiet"])
    res = report["results"]
    assert res[0]["select_only"] is False and res[0]["pred_error"]
    assert res[1]["pred_error"] is None and res[1]["execution_match"] is False
    assert report["summary"]["execution_accuracy"] == 0.0


# ── Generation path with a mocked model (the real Qwen is never loaded) ───────

class _FakeService:
    """Stands in for nl2sql_service: echoes the gold answer for one known question."""

    def __init__(self, answers):
        self.answers, self.calls = answers, []

    def generate_sql(self, question, schema_ddl):
        self.calls.append((question, schema_ddl))
        return {"sql": self.answers.get(question, "SELECT 0"), "latency_ms": 2500, "raw": ""}


def test_gold_as_pred_never_builds_a_generator(monkeypatch, tmp_path):
    def boom(*_a, **_k):
        raise AssertionError("model must not load in gold-as-pred mode")
    monkeypatch.setattr(em.Generator, "_load", boom)
    if (em.SPIDER_DB_DIR / "concert_singer").exists():
        em.main(["--dataset", "spider", "--max-samples", "2", "--gold-as-pred",
                 "--output", str(tmp_path / "r.json"), "--quiet"])


@needs_spider
def test_generate_mode_with_mocked_model(monkeypatch, tmp_path):
    records = em.load_records(em.DEFAULT_TEST_FILES["spider"], 2)
    fake = _FakeService({records[0]["question"]: records[0]["gold_sql"]})

    def fake_load(self):
        self._service, self.device, self.backend = fake, "cpu", "fake"
    monkeypatch.setattr(em.Generator, "_load", fake_load)

    report = em.main(["--dataset", "spider", "--max-samples", "2", "--device", "cpu",
                      "--output", str(tmp_path / "r.json"), "--quiet"])
    assert len(fake.calls) == 2
    question, ddl = fake.calls[0]
    assert question == records[0]["question"] and ddl.startswith("CREATE TABLE")
    assert [r["execution_match"] for r in report["results"]] == [True, False]
    assert report["summary"]["avg_latency_s"] == {"cpu": 2.5}
    assert report["meta"]["mode"] == "generate" and report["meta"]["model_name"] == "checkpoint-875"
