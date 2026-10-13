"""
evaluate_pipeline.py in --mock-generator mode: the 'model' returns the gold SQL, so
every question the pipeline approves must match on execution. Needs the demo DB.
"""
import json
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import evaluate_pipeline  # noqa: E402


def _demo_db_available() -> bool:
    try:
        import psycopg
        with psycopg.connect(evaluate_pipeline.DEFAULT_PG_DSN, connect_timeout=3):
            return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _demo_db_available(), reason="datasphere_demo not reachable")


def test_schema_extraction_has_keys():
    schema = evaluate_pipeline.extract_schema_json(evaluate_pipeline.DEFAULT_PG_DSN)
    tables = {t["name"]: t for t in schema["tables"]}
    assert {"customers", "products", "orders", "order_items"} <= set(tables)
    fk = next(c for c in tables["orders"]["columns"] if c["name"] == "customer_id")
    assert fk["is_foreign_key"] and fk["references_table"] == "customers"
    assert any(c["is_primary_key"] for c in tables["customers"]["columns"])


def test_mock_run_scores_every_approved_answer(tmp_path):
    out = tmp_path / "pipeline.json"
    report = evaluate_pipeline.main(["--mock-generator", "--max-samples", "8", "--quiet", "--output", str(out)])
    s = report["summary"]
    assert s["n"] == 8
    assert s["external_calls_per_100"] == 0
    approved = [r for r in report["results"] if r["status"] == "APPROVED"]
    assert approved and all(r["execution_match"] for r in approved)
    assert json.loads(out.read_text(encoding="utf-8"))["meta"]["prompt_style"] == "mock"
