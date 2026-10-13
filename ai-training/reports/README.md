# Evaluation reports

> **FROZEN TEST SETS: do not edit, regenerate or train on them.**
> `data/processed/test.jsonl` (Spider dev, 1,034 questions) and
> `data/processed/pg_test.jsonl` (50 demo-DB questions) were frozen on 2026-10-13.
> Their SHA-256 hashes are in `data/processed/FROZEN_TEST_SETS.sha256`. Check them with
> `python scripts/build_test_sets.py --check`, or `sha256sum -c FROZEN_TEST_SETS.sha256` run from `data/processed`.
> `build_test_sets.py` refuses to overwrite a frozen file whose content would change unless
> you pass `--force`. Re-freezing invalidates every number in this folder.
>
> | File | SHA-256 |
> |---|---|
> | `test.jsonl` | `6895c9ab3759eb9eec2ab7c33d5af896d578661885a6376c0dab30088a1dee23` |
> | `pg_test.jsonl` | `871607bae78c8254292237dee6e1d23f171b60e980ed0217b1fb0adba0d68f7a` |

This folder holds the JSON reports from `scripts/evaluate_model.py`. Each one is named
`eval_<checkpoint>_<dataset>.json`.

## Leakage warning: `valid.jsonl` is the Spider dev split

`prepare_spider.py` writes Spider `dev.json` to `data/processed/valid.jsonl`.
`test.jsonl` holds the same 1,034 prompts, byte for byte. `build_test_sets.py` reports
1,034 of 1,034 overlapping and the files are identical.

- Any "validation loss" logged during training was computed on the test set. If the eval
  set was `valid.jsonl`, that covers `trainer_state.json`'s eval_loss at steps 200 to 875.
- Choosing checkpoint-200 because of that loss curve, or early stopping on it in step 2.6,
  uses the test set for model selection. Spider EX for any checkpoint picked that way is
  optimistic. pg_test numbers are not affected.
- For the retrain in step 2.6, hold a validation split out of `train_spider.json` (split
  by `db_id`) and keep Spider dev for testing only.

Overlap with `train.jsonl`: 6 question texts match, all generic, such as "How many
employees are there?". They are asked on different databases, so 0 prompts overlap once
the schema is included.

## The two test sets

| | `test.jsonl` | `pg_test.jsonl` |
|---|---|---|
| Source | Spider `dev.json` + `tables.json` | Hand-written for the seeded `datasphere_demo` DB |
| Size | 1,034 | 50 (simple 7, aggregate 7, group 7, join 7, time 7, top-n 7, filter 8) |
| Gold SQL | Spider gold (SQLite) | PostgreSQL. Every query returns at least 1 row (`--verify`) |
| Schema in prompt | Spider DDL, rendered as in `prepare_spider.py` | Live DDL from `utils/schema_formatter.format_schema_as_ddl` |
| Executed on | `data/raw/spider/spider_data/database/<db_id>/<db_id>.sqlite`, read-only | `datasphere_demo` as `datasphere_ro` (`BEGIN READ ONLY`, 30 s `statement_timeout`) |

Each record has `id`, `source`, `db_id`, `question`, `gold_sql`, and `messages`
(system, user and assistant, byte-identical to the training layout). pg records also
have `category` and `"ambiguous": false`: each question is written so it has one
reading, with no clarification expected.

pg keys come from `pg_catalog`, because `information_schema.table_constraints` hides
PKs and FKs from a SELECT-only role.

## Metrics

| Metric | Definition |
|---|---|
| Valid-SQL rate | % of predictions sqlglot parses, in the dataset dialect or the generic one. A raw `Command` fallback counts as invalid. |
| SELECT-only rate | % of predictions that `ai-pipeline/validator.validate_sql` does not BLOCK. A local AST copy of the plan's rules is used if the module is missing. |
| Execution Accuracy (EX) | % whose result rows equal the gold rows (details below). |
| Exact Match | Normalised string equality: sqlglot canonical SQL, lower-cased. Literal values are compared case-insensitively. This is not Spider's component-wise EM. |
| Avg latency (s) | Generation time per question, reported per device (`cpu` or `cuda`). |

How EX compares results:

- Rows are compared as a multiset. Order counts only when the gold SQL has a top-level
  `ORDER BY`.
- Columns may come back in a different order, as in Spider's execution eval.
- Numbers are rounded to 4 decimal places. A midnight timestamp counts as equal to the
  same date.
- Samples whose gold query fails to execute are left out of EX and counted under
  `gold_errors`. Currently there are 0 on both sets.

## How to run (always with the AI venv)

```bash
PY=ai-pipeline/venv/Scripts/python.exe
# sanity dry run: gold SQL as predictions -> must be 100% EX
$PY ai-training/scripts/evaluate_model.py --dataset pg --gold-as-pred
$PY ai-training/scripts/evaluate_model.py --dataset spider --max-samples 100 --gold-as-pred
# real baseline (GPU recommended; CPU bf16 needs ~3 GB RAM and is slow)
$PY ai-training/scripts/evaluate_model.py --checkpoint ai-pipeline/output/checkpoint-875 --dataset pg --device auto
$PY ai-training/scripts/evaluate_model.py --checkpoint ai-pipeline/output/checkpoint-875 --dataset spider --device cuda
# score predictions produced elsewhere (e.g. on Colab) without loading a model
$PY ai-training/scripts/evaluate_model.py --dataset spider --checkpoint checkpoint-200 --predictions-file preds.jsonl
# tests (no model)
$PY -m pytest ai-training/tests -q
```

The demo DB DSN comes from `EVAL_PG_DSN`. The default is
`host=localhost port=5433 dbname=datasphere_demo user=datasphere_ro`.

## Results

| Report | Samples | Valid-SQL | SELECT-only | EX | EM | Latency |
|---|---|---|---|---|---|---|
| `eval_gold-as-pred_pg.json` (metric sanity check) | 50 | 100% | 100% | 100% | 100% | n/a |
| `eval_gold-as-pred_spider.json` (metric sanity check) | 100 | 100% | 100% | 100% | 100% | n/a |
| checkpoint-875, pg | not run yet | | | | | |
| checkpoint-875, spider | not run yet | | | | | |
| checkpoint-200 | not on disk | | | | | |

No real model baseline has been run yet. This machine has no GPU and 7.7 GB of shared
RAM. Run the commands above on a GPU box, or generate predictions on Colab and score them
here with `--predictions-file`.
