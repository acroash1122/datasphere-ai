"""
evaluate_pipeline.py in --mock-generator mode: the 'model' returns the gold SQL, so
every question the pipeline approves must match on execution. Needs the demo DB.
"""
import json
import os
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

import evaluate_pipeline  # noqa: E402

TEST_PG_DSN = os.getenv('EVAL_PG_DSN', evaluate_pipeline.DEFAULT_PG_DSN)


def _demo_db_available() -> bool:
    try:
        import psycopg
        with psycopg.connect(TEST_PG_DSN, connect_timeout=3):
            return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _demo_db_available(), reason="datasphere_demo not reachable")


def test_schema_extraction_has_keys():
    schema = evaluate_pipeline.extract_schema_json(TEST_PG_DSN)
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


def test_evaluation_forces_local_fallback_and_supports_cached_weights(tmp_path, monkeypatch):
    monkeypatch.setenv('LLM_FALLBACK', 'on')
    monkeypatch.setenv('OPENAI_API_KEY', 'must-not-be-used')
    monkeypatch.delenv('HF_HUB_OFFLINE', raising=False)
    monkeypatch.delenv('TRANSFORMERS_OFFLINE', raising=False)
    report = evaluate_pipeline.main([
        '--mock-generator', '--max-samples', '1', '--offline', '--quiet',
        '--output', str(tmp_path / 'offline.json'),
    ])
    import os
    assert report['meta']['llm_fallback'] == 'off'
    assert report['summary']['external_calls_per_100'] == 0
    assert os.environ['HF_HUB_OFFLINE'] == '1'
    assert os.environ['TRANSFORMERS_OFFLINE'] == '1'


def test_focused_evaluation_selects_frozen_ids_and_rejects_unknown_ids(tmp_path):
    report = evaluate_pipeline.main([
        '--mock-generator', '--ids', 'pg_029,pg_022', '--quiet',
        '--output', str(tmp_path / 'focused.json'),
    ])
    assert [r['id'] for r in report['results']] == ['pg_022', 'pg_029']
    assert report['meta']['selected_ids'] == ['pg_022', 'pg_029']
    with pytest.raises(SystemExit):
        evaluate_pipeline.main(['--mock-generator', '--ids', 'missing'])
