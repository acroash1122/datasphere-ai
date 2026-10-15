"""
Tests for the retraining kit (plan step 2.6). No model, no GPU, no database.

  split_validation.py        deterministic, db-stratified, no overlap with the frozen test sets
  make_pg_training_data.py   transpile filter drops invalid SQL; every pg_train gold parses and
                             is APPROVED by the validator; no pg_test overlap
  train_lora.py              --dry-run exits 0 without importing torch; version-tolerant config;
                             refuses the frozen test sets
  retrain_early_stopping.ipynb  valid nbformat v4

Run: ai-pipeline/venv/Scripts/python.exe -m pytest ai-training/tests/test_retrain_kit.py -q
Tests that need generated data are skipped when the file is missing (run split_validation.py
and make_pg_training_data.py first).
"""

import json
import random
import re
import subprocess
import sys
from pathlib import Path

import pytest

TRAINING_DIR  = Path(__file__).resolve().parent.parent
SCRIPTS_DIR   = TRAINING_DIR / "scripts"
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"
NOTEBOOK      = TRAINING_DIR / "notebooks" / "retrain_early_stopping.ipynb"
PIPELINE_DIR  = TRAINING_DIR.parent / "ai-pipeline"
sys.path.insert(0, str(SCRIPTS_DIR))

import split_validation as sv          # noqa: E402
import make_pg_training_data as mpg    # noqa: E402
import train_lora as tl                # noqa: E402

TRAIN, TEST, PG_TEST = (PROCESSED_DIR / n for n in ("train.jsonl", "test.jsonl", "pg_test.jsonl"))
TRAIN_V2, VALID_V2, PG_TRAIN = (PROCESSED_DIR / n for n in ("train_v2.jsonl", "valid_v2.jsonl", "pg_train.jsonl"))


def need(*paths):
    missing = [p.name for p in paths if not p.exists()]
    if missing:
        pytest.skip(f"missing {missing}")


def user_of(rec):
    return next(m["content"] for m in rec["messages"] if m["role"] == "user")


def question_of(rec):
    return re.match(r"^Question: (.*?)\nSchema:\n", user_of(rec), re.DOTALL).group(1)


@pytest.fixture(scope="module")
def pg_train():
    need(PG_TRAIN)
    return sv.read_jsonl(PG_TRAIN)


@pytest.fixture(scope="module")
def templates(pg_train):
    return [r for r in pg_train if r["source"] == "pg_template"]


# ── split_validation.py ───────────────────────────────────────────────────────

def _fake(db, q):
    ddl = f"CREATE TABLE {db} (id number);"
    return {"db_id": db, "messages": [{"role": "system", "content": mpg.SYSTEM_PROMPT},
                                      {"role": "user", "content": f"Question: {q}\nSchema:\n{ddl}"},
                                      {"role": "assistant", "content": "SELECT 1"}]}


def test_split_records_is_deterministic_stratified_and_keeps_duplicates_together():
    records = [_fake(f"db{d}", f"q{i % 37}") for d in range(5) for i in range(60)]
    a = sv.split_records(records, 0.05, 42, {})
    b = sv.split_records(records, 0.05, 42, {})
    assert [id(r) for r in a[1]] == [id(r) for r in b[1]]
    c = sv.split_records(records, 0.05, 7, {})
    assert {id(r) for r in c[1]} != {id(r) for r in a[1]}
    train, valid = a
    assert {r["db_id"] for r in valid} == {f"db{d}" for d in range(5)}           # every db contributes
    train_prompts = {user_of(r) for r in train}
    assert not any(user_of(r) in train_prompts for r in valid)                     # duplicates stay together
    assert len(train) + len(valid) == len(records)


def test_allocate_hits_the_exact_target():
    sizes = {"a": 100, "b": 37, "c": 1, "d": 9}
    alloc = sv.allocate(sizes, 0.05)
    assert sum(alloc.values()) == round(sum(sizes.values()) * 0.05)
    assert alloc["c"] == 0


def test_split_files_are_reproducible_and_leak_free(tmp_path):
    need(TRAIN, TEST, PG_TEST, TRAIN_V2, VALID_V2)
    result = sv.main(["--out-dir", str(tmp_path)])
    assert (tmp_path / "train_v2.jsonl").read_bytes() == TRAIN_V2.read_bytes()
    assert (tmp_path / "valid_v2.jsonl").read_bytes() == VALID_V2.read_bytes()
    assert result["valid"] / (result["train"] + result["valid"]) == pytest.approx(0.05, abs=0.005)

    train, valid = sv.read_jsonl(TRAIN_V2), sv.read_jsonl(VALID_V2)
    frozen = sv.read_jsonl(TEST) + sv.read_jsonl(PG_TEST)
    frozen_q = {sv.norm_question(question_of(r)) for r in frozen}
    frozen_p = {user_of(r) for r in frozen}
    for rec in train + valid:
        assert sv.norm_question(question_of(rec)) not in frozen_q
        assert user_of(rec) not in frozen_p
    train_p = {user_of(r) for r in train}
    assert not any(user_of(r) in train_p for r in valid)
    assert len({r["id"] for r in train + valid}) == len(train) + len(valid)


# ── make_pg_training_data.py: transpile filter ────────────────────────────────

DDL = ("CREATE TABLE orders (order_id number, customer_id number, status text, amount number, placed text);\n"
       "CREATE TABLE customers (customer_id number, name text, city text);")


@pytest.mark.parametrize("sql, expected", [
    ("SELECT count(*) FROM orders WHERE status  =  \"completed\"",
     "SELECT COUNT(*) FROM orders WHERE status = 'completed'"),
    ("SELECT name FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders)",
     "SELECT name FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders)"),
    ("SELECT name FROM customers ORDER BY name LIMIT 3", "SELECT name FROM customers ORDER BY name LIMIT 3"),
    ("SELECT amount / order_id FROM orders WHERE status IS NOT NULL",
     "SELECT amount / order_id FROM orders WHERE status IS NOT NULL"),
])
def test_transpile_produces_clean_postgres(sql, expected):
    pg_sql, reason, _ = mpg.transpile_sqlite_to_pg(sql, DDL)
    assert reason is None
    assert pg_sql == expected


@pytest.mark.parametrize("sql", [
    "SELECT nope FROM orders",                              # unknown column
    "SELECT * FROM invoices",                               # unknown table
    "SELECT 1; DROP TABLE orders",                          # stacked statements
    "DROP TABLE orders",                                    # not a read query
    "SELECT name FROM customers WHERE name LIKE 'a%' COLLATE NOCASE",   # SQLite-only
    "SELECT FROM WHERE",                                    # garbage
])
def test_transpile_filter_drops_invalid(sql):
    pg_sql, reason, _ = mpg.transpile_sqlite_to_pg(sql, DDL)
    assert pg_sql is None and reason


def test_transpile_records_keeps_only_valid_and_reports_reasons():
    good = _fake("x", "how many orders")
    good["id"] = "train_00001"
    good["messages"][1]["content"] = f"Question: how many orders\nSchema:\n{DDL}"
    good["messages"][2]["content"] = "SELECT count(*) FROM orders"
    bad = json.loads(json.dumps(good))
    bad["id"] = "train_00002"
    bad["messages"][2]["content"] = "SELECT missing_col FROM orders"
    out, reasons, _ = mpg.transpile_records([good, bad], "train")
    assert [r["orig_id"] for r in out] == ["train_00001"]
    assert sum(reasons.values()) == 1
    assert out[0]["messages"][2]["content"] == "SELECT COUNT(*) FROM orders"


# ── pg_train.jsonl contents ───────────────────────────────────────────────────

def test_pg_train_layout_and_prompt(pg_train):
    mpg.check_prompt_parity()
    for rec in pg_train:
        roles = [m["role"] for m in rec["messages"]]
        assert roles == ["system", "user", "assistant"]
        assert rec["messages"][0]["content"] == mpg.SYSTEM_PROMPT
        assert re.match(r"^Question: .+\nSchema:\nCREATE TABLE ", user_of(rec), re.DOTALL)
        assert rec["split"] in ("train", "valid")


def test_template_counts_and_coverage(templates):
    assert 200 <= len(templates) <= 400
    schemas = {r["schema"] for r in templates}
    assert {"demo", "hr", "saas"} <= schemas
    joined = "\n".join(r["gold_sql"] for r in templates)
    for needle in ("date_trunc('month'", "EXTRACT(QUARTER", "EXTRACT(YEAR", "ILIKE", "::numeric", "INTERVAL",
                   "FILTER (WHERE", "WITH ", "OVER (", "status = 'cancelled'", "LIMIT"):
        assert needle in joined, needle


def test_template_golds_parse_and_pass_validator(templates):
    import sqlglot
    for rec in templates:
        ddl = user_of(rec).split("\nSchema:\n", 1)[1]
        sqlglot.parse_one(rec["gold_sql"], read="postgres")
        ok, error = mpg.is_approved(rec["gold_sql"], ddl)
        assert ok, (rec["id"], error)
        if rec["schema"] == "demo":
            assert rec["gold_rows"] and rec["gold_rows"] > 0          # verified on the demo DB


def test_sample_of_transpiled_golds_pass_validator(pg_train):
    import sqlglot
    transpiled = [r for r in pg_train if r["source"] == "spider_transpiled"]
    for rec in random.Random(0).sample(transpiled, min(300, len(transpiled))):
        sql = rec["messages"][2]["content"]
        assert len([s for s in sqlglot.parse(sql, read="postgres") if s is not None]) == 1
        ok, error = mpg.is_approved(sql, user_of(rec).split("\nSchema:\n", 1)[1])
        assert ok, (rec["id"], error)
        assert "NULLS FIRST" not in sql and "NULLS LAST" not in sql and "NULLIF(" not in sql


def test_demo_template_ddl_matches_inference_rendering(templates):
    need(PG_TEST)
    pg_test_ddl = user_of(sv.read_jsonl(PG_TEST)[0]).split("\nSchema:\n", 1)[1]
    full_demo = [r for r in templates if r["schema"] == "demo" and r["schema_view"] == "full"]
    assert full_demo
    for rec in full_demo:
        assert user_of(rec).split("\nSchema:\n", 1)[1] == pg_test_ddl


def test_no_pg_test_overlap(pg_train, templates):
    need(PG_TEST)
    fuzz = pytest.importorskip("rapidfuzz.fuzz")
    pg_test = sv.read_jsonl(PG_TEST)
    test_q = [mpg._norm_q(r["question"]) for r in pg_test]
    test_gold = {mpg.normalise_sql(r["gold_sql"], "postgres") for r in pg_test}
    for rec in templates:
        q = mpg._norm_q(rec["question"])
        assert max(fuzz.ratio(q, t) for t in test_q) < mpg.NEAR_DUP_RATIO, rec["question"]
        if rec["schema"] == "demo":
            assert mpg.normalise_sql(rec["gold_sql"], "postgres") not in test_gold, rec["id"]
    test_prompts = {user_of(r) for r in pg_test}
    assert not any(user_of(r) in test_prompts for r in pg_train)


# ── train_lora.py ─────────────────────────────────────────────────────────────

def test_dry_run_exits_zero_without_importing_torch(tmp_path):
    need(TRAIN_V2, VALID_V2, PG_TRAIN)
    code = (
        "import sys; sys.path.insert(0, r'%s'); import train_lora; "
        "train_lora.main(['--dry-run', '--output-dir', r'%s']); "
        "heavy = [m for m in ('torch', 'transformers', 'trl', 'peft', 'datasets') if m in sys.modules]; "
        "assert not heavy, heavy" % (SCRIPTS_DIR, tmp_path)
    )
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300)
    assert proc.returncode == 0, proc.stderr[-2000:]
    assert "DRY RUN OK" in proc.stdout
    assert '"eval_prompts_in_train": 0' in proc.stdout
    assert not any(tmp_path.iterdir())                       # a dry run writes nothing

    cli = subprocess.run([sys.executable, str(SCRIPTS_DIR / "train_lora.py"), "--dry-run",
                          "--output-dir", str(tmp_path)], capture_output=True, text=True, timeout=300)
    assert cli.returncode == 0, cli.stderr[-2000:]


def test_dry_run_data_mix():
    need(TRAIN_V2, VALID_V2, PG_TRAIN)
    result = tl.main(["--dry-run", "--pg-oversample", "2"])
    stats, cfg = result["stats"], result["config"]
    assert stats["eval_prompts_in_train"] == 0
    assert stats["counts"]["train_pg_template"] == 2 * stats["pg_template_unique_train"]
    assert stats["spider_target"] == "transpiled"
    assert cfg["eval_steps"] == cfg["save_steps"] == 50
    assert cfg["load_best_model_at_end"] and cfg["metric_for_best_model"] == "eval_loss"
    assert cfg["greater_is_better"] is False and cfg["save_total_limit"] == 3
    assert cfg["num_train_epochs"] == 2 and cfg["fp16"] is True
    assert tl.lora_config_kwargs(tl.parse_args([]))["target_modules"] == tl.TARGET_MODULES


def test_training_config_handles_old_and_new_field_names():
    args = tl.parse_args([])
    new_fields = {"output_dir", "eval_strategy", "max_length", "completion_only_loss", "eval_steps",
                  "save_steps", "load_best_model_at_end", "fp16"}
    cfg, extra, _ = tl.training_config(args, new_fields)
    assert cfg["eval_strategy"] == "steps" and cfg["max_length"] == 2048 and cfg["completion_only_loss"]
    assert set(cfg) <= new_fields and not extra

    old_fields = {"output_dir", "evaluation_strategy", "max_seq_length", "eval_steps", "save_steps", "fp16"}
    cfg, extra, notes = tl.training_config(args, old_fields)
    assert cfg["evaluation_strategy"] == "steps" and cfg["max_seq_length"] == 2048
    assert "eval_strategy" not in cfg and "completion_only_loss" not in cfg and notes

    oldest = {"output_dir", "evaluation_strategy", "eval_steps", "save_steps"}
    cfg, extra, _ = tl.training_config(args, oldest)
    assert extra == {"max_seq_length": 2048}

    with pytest.raises(SystemExit):
        tl.training_config(tl.parse_args(["--save-steps", "75"]), None)


@pytest.mark.parametrize("flag, name", [("--valid-file", "valid.jsonl"), ("--valid-file", "test.jsonl"),
                                        ("--train-file", "pg_test.jsonl")])
def test_refuses_frozen_test_sets(flag, name):
    with pytest.raises(SystemExit, match="refusing"):
        tl.build_examples(tl.parse_args([flag, name]))


def test_to_rows_formats():
    msgs = _fake("x", "q")["messages"]
    assert tl.to_rows([msgs], "completion") == [{"prompt": msgs[:2], "completion": msgs[2:]}]
    assert tl.to_rows([msgs], "all") == [{"messages": msgs}]


def test_summarise_state_marks_best_and_early_stop():
    history = [{"step": 10, "loss": 1.0}, {"step": 50, "eval_loss": 0.9}, {"step": 100, "eval_loss": 0.7},
               {"step": 150, "eval_loss": 0.75}, {"step": 200, "eval_loss": 0.8}, {"step": 250, "eval_loss": 0.85}]
    s = tl.summarise_state(history, "/x/checkpoint-100", 0.7, 250, 1858)
    assert s["best_step"] == 100 and s["stopped_step"] == 250 and s["early_stopped"]
    s = tl.summarise_state(history, None, None, 1858, 1858)
    assert s["best_step"] == 100 and s["best_eval_loss"] == 0.7 and not s["early_stopped"]


# ── notebook ──────────────────────────────────────────────────────────────────

def test_notebook_is_valid_nbformat_v4():
    nbformat = pytest.importorskip("nbformat")
    raw = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
    assert raw["nbformat"] == 4
    nb = nbformat.read(str(NOTEBOOK), as_version=4)
    nbformat.validate(nb)
    source = "\n".join(c.source for c in nb.cells)
    for needle in ("drive.mount", "requirements-train.txt", "split_validation.py", "pg_train.jsonl",
                   "train_lora.py --dry-run", "--resume", "--predict", "pg_test.jsonl", "test.jsonl",
                   "adapter_model.safetensors", "chat_template.jinja", "files.download", "git"):
        assert needle in source, needle
    assert all(c.get("outputs", []) == [] for c in nb.cells if c.cell_type == "code")


def test_loss_curve_png(tmp_path):
    pytest.importorskip("matplotlib")                        # installed on Colab, not in the laptop venv
    history = [{"step": s, "loss": 1.0 / s} for s in range(10, 260, 10)]
    history += [{"step": s, "eval_loss": l} for s, l in ((50, 0.9), (100, 0.7), (150, 0.75), (200, 0.8), (250, 0.85))]
    summary = tl.summarise_state(history, "/x/checkpoint-100", 0.7, 250, 1858)
    tl.plot_losses(history, summary, tmp_path / "loss_curve.png")
    assert (tmp_path / "loss_curve.png").stat().st_size > 1000


def test_predict_mode_uses_the_evaluator_interfaces():
    import evaluate_model as em
    for name in ("Generator", "load_records", "split_user_content"):
        assert hasattr(em, name)
    with pytest.raises(SystemExit, match="--predict needs"):
        tl.main(["--predict", "--adapter", "x"])
