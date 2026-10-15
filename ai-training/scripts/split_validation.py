"""
Carves a leak-free validation split out of train.jsonl (plan step 2.6).

Why: data/processed/valid.jsonl is Spider dev, byte-identical to the frozen test set
test.jsonl, so the eval_loss of the first training run (and any early stopping on it)
used the test set for model selection. This script holds out a seeded ~5% of the
TRAINING examples instead, stratified by database, and never touches Spider dev.

  in : data/processed/train.jsonl                 (Spider train, prepare_spider.py)
  out: data/processed/train_v2.jsonl              (~95%, used for training)
       data/processed/valid_v2.jsonl              (~5%,  used for eval_loss / early stopping)

Rules
  - db_id comes from the record when present, else it is recovered by matching the
    schema DDL in the user message against Spider's tables.json (rendered exactly as
    prepare_spider.py does), else falls back to a hash of the DDL.
  - Every database contributes round(5%) of its examples (largest-remainder rounding so
    the total is exactly round(N * frac)); databases with a single prompt stay in train.
  - Records whose user prompt is identical go to the SAME side (Spider train has a few
    duplicate questions), so the validation prompts never appear in train_v2.
  - Records whose question text equals a test.jsonl / pg_test.jsonl question (6 generic
    ones such as "How many employees are there?") are dropped from both outputs.
    test.jsonl / pg_test.jsonl are read ONLY for this check; the script asserts zero
    question and zero prompt overlap with them before writing anything.
  - Deterministic: same input + seed gives byte-identical files (sha256 printed).

Usage (paths resolve against this file, any CWD works):
  python split_validation.py                  # 5%, seed 42
  python split_validation.py --frac 0.05 --seed 42 --out-dir ../data/processed
"""

import argparse
import hashlib
import json
import random
import re
import sys
from collections import defaultdict
from pathlib import Path

SCRIPT_DIR    = Path(__file__).resolve().parent
TRAINING_DIR  = SCRIPT_DIR.parent
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"
SPIDER_DIR    = TRAINING_DIR / "data" / "raw" / "spider" / "spider_data"

TRAIN_FILE   = PROCESSED_DIR / "train.jsonl"
TEST_FILE    = PROCESSED_DIR / "test.jsonl"
PG_TEST_FILE = PROCESSED_DIR / "pg_test.jsonl"

_USER_RE = re.compile(r"^Question: (.*?)\nSchema:\n(.*)$", re.DOTALL)


# ── Record helpers ────────────────────────────────────────────────────────────

def read_jsonl(path: Path) -> list:
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(items: list, path: Path) -> str:
    data = "".join(json.dumps(item, ensure_ascii=False) + "\n" for item in items).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return hashlib.sha256(data).hexdigest()


def user_content(record: dict) -> str:
    return next(m["content"] for m in record["messages"] if m["role"] == "user")


def split_user(record: dict) -> tuple:
    """(question, schema_ddl) from 'Question: ...\\nSchema:\\n<DDL>'."""
    match = _USER_RE.match(user_content(record))
    if not match:
        return record.get("question", ""), ""
    return record.get("question") or match.group(1), match.group(2)


def norm_question(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip().lower())


# ── db_id recovery ────────────────────────────────────────────────────────────

def spider_schema_to_db(tables_path: Path) -> dict:
    """{schema_ddl: db_id}, DDL rendered exactly like prepare_spider.build_schema_map."""
    if not tables_path.exists():
        return {}
    with open(tables_path, "r", encoding="utf-8") as f:
        tables = json.load(f)
    mapping = {}
    for db in tables:
        lines = []
        for t_idx, t_name in enumerate(db["table_names_original"]):
            cols = [f"{name} {db['column_types'][c_idx]}"
                    for c_idx, (owner, name) in enumerate(db["column_names_original"])
                    if owner == t_idx and name != "*"]
            lines.append(f"CREATE TABLE {t_name} ({', '.join(cols)});")
        mapping.setdefault("\n".join(lines), db["db_id"])
    return mapping


def db_key(record: dict, ddl_to_db: dict) -> str:
    if record.get("db_id"):
        return record["db_id"]
    _, ddl = split_user(record)
    if ddl in ddl_to_db:
        return ddl_to_db[ddl]
    return "schema_" + hashlib.sha1(ddl.encode("utf-8")).hexdigest()[:10]


# ── Split ─────────────────────────────────────────────────────────────────────

def allocate(group_sizes: dict, frac: float) -> dict:
    """Validation units per group: largest-remainder rounding to round(total * frac)."""
    total_units = sum(group_sizes.values())
    target = round(total_units * frac)
    quotas = {g: n * frac for g, n in group_sizes.items()}
    alloc = {g: int(q) for g, q in quotas.items()}
    # a group with one unit cannot give it away without vanishing from train
    for g, n in group_sizes.items():
        if n < 2:
            alloc[g] = 0
    remaining = target - sum(alloc.values())
    order = sorted((g for g, n in group_sizes.items() if n >= 2 and alloc[g] < n - 1),
                   key=lambda g: (-(quotas[g] - int(quotas[g])), g))
    for g in order:
        if remaining <= 0:
            break
        alloc[g] += 1
        remaining -= 1
    return alloc


def split_records(records: list, frac: float, seed: int, ddl_to_db: dict) -> tuple:
    """Returns (train, valid) record lists. Units = distinct user prompts within a db."""
    groups = defaultdict(lambda: defaultdict(list))        # db -> prompt -> [indices]
    for idx, rec in enumerate(records):
        groups[db_key(rec, ddl_to_db)][user_content(rec)].append(idx)

    alloc = allocate({db: len(units) for db, units in groups.items()}, frac)
    valid_idx = set()
    for db in sorted(groups):
        prompts = sorted(groups[db])                        # stable order before shuffling
        rng = random.Random(f"{seed}:{db}")
        rng.shuffle(prompts)
        for prompt in prompts[:alloc[db]]:
            valid_idx.update(groups[db][prompt])

    train, valid = [], []
    for idx, rec in enumerate(records):
        (valid if idx in valid_idx else train).append(rec)
    return train, valid


def annotate(records: list, ddl_to_db: dict, prefix: str) -> list:
    """Adds id/db_id/question; `messages` is kept byte-identical."""
    out = []
    for rec in records:
        question, _ = split_user(rec)
        out.append({
            "id":       rec.get("id") or f"{prefix}_{rec['_line']:05d}",
            "source":   rec.get("source", "spider_train"),
            "db_id":    db_key(rec, ddl_to_db),
            "question": question,
            "messages": rec["messages"],
        })
    return out


# ── Overlap guard ─────────────────────────────────────────────────────────────

def frozen_sets(paths: list) -> tuple:
    """(questions, prompts) of the frozen test sets, normalised for comparison."""
    questions, prompts = set(), set()
    for path in paths:
        if not path.exists():
            print(f"WARNING: {path.name} not found, overlap check skipped for it", file=sys.stderr)
            continue
        for rec in read_jsonl(path):
            questions.add(norm_question(split_user(rec)[0]))
            prompts.add(user_content(rec))
    return questions, prompts


def overlap(records: list, questions: set, prompts: set) -> dict:
    return {
        "question_overlap": sum(norm_question(split_user(r)[0]) in questions for r in records),
        "prompt_overlap":   sum(user_content(r) in prompts for r in records),
    }


# ── Main ──────────────────────────────────────────────────────────────────────

def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Seeded, db-stratified validation split of train.jsonl")
    p.add_argument("--train-file", default=str(TRAIN_FILE))
    p.add_argument("--test-files", nargs="*", default=[str(TEST_FILE), str(PG_TEST_FILE)],
                   help="frozen test sets, read only for the overlap check")
    p.add_argument("--tables-json", default=str(SPIDER_DIR / "tables.json"),
                   help="Spider tables.json, used to recover db_id from the schema DDL")
    p.add_argument("--out-dir", default=str(PROCESSED_DIR))
    p.add_argument("--frac", type=float, default=0.05)
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args(argv)


def main(argv=None) -> dict:
    args = parse_args(argv)
    out_dir = Path(args.out_dir)
    records = read_jsonl(Path(args.train_file))
    for idx, rec in enumerate(records):
        rec["_line"] = idx

    ddl_to_db = spider_schema_to_db(Path(args.tables_json))
    questions, prompts = frozen_sets([Path(p) for p in args.test_files])

    leaked = [r for r in records
              if norm_question(split_user(r)[0]) in questions or user_content(r) in prompts]
    leaked_lines = {r["_line"] for r in leaked}
    kept = [r for r in records if r["_line"] not in leaked_lines]
    print(f"Loaded {len(records)} records from {Path(args.train_file).name}; "
          f"dropped {len(leaked)} whose question/prompt appears in a frozen test set")
    for r in leaked:
        print(f"  dropped: {split_user(r)[0]!r} ({db_key(r, ddl_to_db)})")

    train, valid = split_records(kept, args.frac, args.seed, ddl_to_db)
    train_out = annotate(train, ddl_to_db, "train")
    valid_out = annotate(valid, ddl_to_db, "train")

    # ── assertions before anything is written ──
    train_prompts = {user_content(r) for r in train_out}
    within = sum(user_content(r) in train_prompts for r in valid_out)
    ov_train = overlap(train_out, questions, prompts)
    ov_valid = overlap(valid_out, questions, prompts)
    assert within == 0, f"{within} validation prompts also appear in train_v2"
    assert ov_train == {"question_overlap": 0, "prompt_overlap": 0}, ov_train
    assert ov_valid == {"question_overlap": 0, "prompt_overlap": 0}, ov_valid
    assert len(train_out) + len(valid_out) == len(kept)

    dbs_train = {r["db_id"] for r in train_out}
    dbs_valid = {r["db_id"] for r in valid_out}
    unresolved = sorted(d for d in dbs_train | dbs_valid if d.startswith("schema_"))
    sha_train = write_jsonl(train_out, out_dir / "train_v2.jsonl")
    sha_valid = write_jsonl(valid_out, out_dir / "valid_v2.jsonl")

    print(f"Databases: {len(dbs_train | dbs_valid)} ({len(unresolved)} identified by DDL hash only); "
          f"{len(dbs_valid)} contribute to validation")
    print(f"train_v2.jsonl: {len(train_out)} records  sha256 {sha_train}")
    print(f"valid_v2.jsonl: {len(valid_out)} records  sha256 {sha_valid}  "
          f"({100 * len(valid_out) / max(1, len(kept)):.2f}%, seed {args.seed})")
    print(f"Overlap with frozen test sets -> train_v2 {ov_train}, valid_v2 {ov_valid}; "
          f"valid prompts also in train_v2: {within}")
    print("PASS: no overlap with test.jsonl / pg_test.jsonl, validation disjoint from train")
    return {"train": len(train_out), "valid": len(valid_out), "dropped": len(leaked),
            "sha_train": sha_train, "sha_valid": sha_valid}


if __name__ == "__main__":
    main()
