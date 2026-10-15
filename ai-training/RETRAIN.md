# Retraining the Text-to-SQL adapter (plan step 2.6)

This guide retrains the QLoRA adapter for `Qwen/Qwen2.5-Coder-1.5B-Instruct` on Google Colab,
with early stopping and PostgreSQL-targeted data, then installs and scores the result on the laptop.
The laptop has no GPU, so only the data preparation and the scoring run there.

## Why retrain

| Problem with `checkpoint-875` | Fix in this kit |
|---|---|
| `valid.jsonl` **is** the Spider dev set, which is also the frozen `test.jsonl`. The old `eval_loss` (best 1.105 at step 200, rising to 1.371 at step 875, so overfitting) was measured on the test set. | `split_validation.py` holds out 5% of Spider **train**, stratified by database, as `valid_v2.jsonl`. `train_lora.py` refuses `test.jsonl`, `pg_test.jsonl` and `valid.jsonl` by name and by sha256. |
| No early stopping. The last checkpoint was used. | Eval and save every 50 steps. `load_best_model_at_end` on `eval_loss`. `EarlyStoppingCallback(patience=3)`. Up to 2 epochs. |
| Errors in the real pg evaluation (`reports/pipeline_checkpoint-875_chat_pg_v2.json`): one total instead of per-month rows, `'Cancelled'` instead of `'cancelled'`, `"completed"` with double quotes, top-N answers without the metric, `strftime`/`YEAR()` | `make_pg_training_data.py`: Spider targets are re-written for PostgreSQL (double-quoted strings become `'...'`), and 292 PostgreSQL template examples are added on the demo schema plus two invented schemas. |

## Files

| File | What it does |
|---|---|
| `scripts/split_validation.py` | `train.jsonl` → `train_v2.jsonl` (6,639) + `valid_v2.jsonl` (349). Seed 42, stratified by `db_id`. Asserts zero overlap with the frozen test sets. |
| `scripts/make_pg_training_data.py` | Builds `pg_train.jsonl`: 6,987 transpiled Spider records plus 292 PostgreSQL templates. **Needs the demo DB.** |
| `scripts/train_lora.py` | Colab trainer. `--dry-run` needs no model. `--predict` writes predictions for `evaluate_model.py`. |
| `notebooks/retrain_early_stopping.ipynb` | The Colab notebook. |
| `requirements-train.txt` | pip packages for Colab. |
| `tests/test_retrain_kit.py` | pytest checks. No model or GPU needed. |

The three generated `.jsonl` files can be rebuilt with the commands below. `.gitignore` lists only
`train.jsonl` and `valid.jsonl`, so `train_v2.jsonl` (9.3 MB), `valid_v2.jsonl` and
`pg_train.jsonl` (10.7 MB) **are not ignored**. To keep them out of git, add them to `.gitignore`.

## 1. Prepare on the laptop

Run from `datasphere-ai/` (Git Bash). The demo DB must be running (`localhost:5433`, `datasphere_demo`).

```bash
PY=ai-pipeline/venv/Scripts/python.exe
$PY ai-training/scripts/split_validation.py           # ~5 s
$PY ai-training/scripts/make_pg_training_data.py      # ~2.5 min, runs every demo gold READ ONLY
$PY ai-training/scripts/train_lora.py --dry-run       # data mix + config, no model
$PY -m pytest ai-training/tests/test_retrain_kit.py -q
```

Expected output, from the run that produced the current files:

```
train_v2.jsonl: 6639 records  sha256 b46db8128c25af88ca1f3b3fb0ad35fad2f6a0696d423f3a9302f8444e1b7636
valid_v2.jsonl: 349 records  sha256 a193a59e59ff65c2a6c8fee189d67dde933e4253ebb1986927ef13c6deecc333  (4.99%, seed 42)
train_v2.jsonl: 6639 records -> 6639 kept (100.0%), 0 dropped; 3479 targets changed, 1846 "string" literals fixed
112 templates -> 296 candidates -> 292 kept
pg_train.jsonl: 7279 records (6987 spider_transpiled, 292 pg_template)
steps/epoch 929, max steps 1858 (2 epochs)
```

Build the upload zip. The command leaves out venvs, model weights, raw datasets and `.env` files:

```bash
tar -a -c -f datasphere-retrain.zip --exclude=venv --exclude=__pycache__ --exclude=.pytest_cache \
    --exclude=ai-pipeline/output --exclude=ai-training/data/raw --exclude=ai-training/runs \
    --exclude=.env --exclude=*.log ai-training ai-pipeline
```

The zip is about 1.5 MB. Upload it to Google Drive as `MyDrive/datasphere/datasphere-retrain.zip`.

Optional: to compare against the old model on the same GPU and the same questions, also upload
`ai-pipeline/output/checkpoint-875/` to `MyDrive/datasphere/checkpoint-875/`. You only need
`adapter_config.json`, `adapter_model.safetensors`, `tokenizer.json`, `tokenizer_config.json` and
`chat_template.jinja`.

## 2. Run on Colab

1. Open `ai-training/notebooks/retrain_early_stopping.ipynb` in Colab (File → Upload notebook).
2. Choose **Runtime → Change runtime type → T4 GPU**.
3. Run the cells in order:
   - **Mount Drive.** Edit the settings in that cell if your paths differ: `DRIVE_ROOT`,
     `OUTPUT_DIR`, `NEW_NAME` (default `checkpoint-retrain-es`) and `SPIDER_SAMPLES` (default 300; 0 = all 1,034).
   - **Get the repository.** Uses the zip by default. To clone instead, set `GIT_URL`. A clone does
     not contain the gitignored data, so also upload `train_v2.jsonl`, `valid_v2.jsonl` and
     `pg_train.jsonl` to `MyDrive/datasphere/data/`.
   - **Check data.** Stops if `pg_train.jsonl` is missing, since Colab cannot build it. Runs
     `split_validation.py` if needed and checks the frozen test-set hashes.
   - **Install.** Runs `pip install -r requirements-train.txt`.
   - **Dry run.** Optionally, run the 3-minute smoke test too.
   - **Train.** `train_lora.py --output-dir <Drive> --resume`.
   - **Results.** Shows the best step, best eval loss, stopped step and `loss_curve.png`.
   - **Predictions.** Runs `pg_test.jsonl` (50) and the first `SPIDER_SAMPLES` of `test.jsonl`
     through the app's own `nl2sql_service.generate_sql` (4-bit GPU loader).
   - **Download.** Downloads `checkpoint-retrain-es.zip`. A copy is also saved to Drive.
4. If the session disconnects, run sections 1–4 again, then section 6. `--resume` picks up the
   newest checkpoint on Drive.

### Expected runtime on a T4 (16 GB)

| Step | Time |
|---|---|
| Install + model download | ~5 min |
| Training, 929 steps/epoch (batch 1 × grad-accum 8, 7,428 examples) | ~4–5 s/step. Early stopping usually ends the run within the first epoch, at 45 min–1.5 h. Running the full 2 epochs (1,858 steps) takes ~3 h. |
| One evaluation (378 examples, batch 4) | ~1–1.5 min, every 50 steps |
| Predictions: 50 pg + 300 Spider | ~10–15 min per adapter |

These are estimates from the first run (eval took 238 s for 1,034 examples at batch 1). Colab's free
tier can disconnect after a few idle hours. Keep the tab open, or use `--resume`.

### Training settings (same as the first run unless noted)

base `Qwen/Qwen2.5-Coder-1.5B-Instruct`, 4-bit NF4 + double quant, LoRA r=16, alpha=32,
dropout=0.05 on q, k, v, o, gate, up and down proj, lr 2e-4 linear, batch 1 × grad-accum 8,
`paged_adamw_8bit`, gradient checkpointing, plus:

- fp16 AMP. The LoRA weights are cast to fp32 so the GradScaler works; the first run hit the fp16
  problem and fell back to fp32. If you still get `Attempting to unscale FP16 gradients`, use
  `--precision fp32`. On A100 or L4, use `--precision bf16`.
- Loss on the SQL completion only (conversational prompt/completion, same chat template as at
  inference). `--loss-on all` gives the first run's all-token loss. This means the new eval loss
  **cannot be compared** with the old 1.105 / 1.371.
- `--max-length 2048`. The TRL default of 1024 cuts the SQL off the ~1–2% longest Spider prompts.
- Data mix: Spider train with PostgreSQL-rewritten targets (`--spider-target transpiled`), plus
  263 template examples × 3 (`--pg-oversample 3`). Eval: 348 transpiled valid_v2 examples, 1 original
  (its transpile was rejected) and 29 held-out templates.

## 3. Install the new checkpoint

1. Unzip `checkpoint-retrain-es.zip` into `ai-pipeline/output/`. That gives
   `ai-pipeline/output/checkpoint-retrain-es/adapter_config.json`, `adapter_model.safetensors`,
   `tokenizer.json`, `tokenizer_config.json`, `chat_template.jinja`, `training_summary.json`,
   `loss_curve.png` and `preds_*.jsonl`.
2. In `ai-pipeline/.env`, set `ADAPTER_PATH=./output/checkpoint-retrain-es`. Relative paths resolve
   against `ai-pipeline/`. Keep `checkpoint-875`: switching back is a one-line change.
3. Restart the AI service. `GET /health` (model status) should show the new `adapter_path`.

## 4. Score it on the laptop and compare with checkpoint-875

Raw model on the frozen test sets, using the Colab predictions (no model load, takes seconds):

```bash
PY=ai-pipeline/venv/Scripts/python.exe
NEW=ai-pipeline/output/checkpoint-retrain-es
$PY ai-training/scripts/evaluate_model.py --dataset pg --checkpoint $NEW \
    --predictions-file $NEW/preds_checkpoint-retrain-es_pg.jsonl
$PY ai-training/scripts/evaluate_model.py --dataset spider --max-samples 300 --checkpoint $NEW \
    --predictions-file $NEW/preds_checkpoint-retrain-es_spider300.jsonl
# the same for checkpoint-875 if you ran the optional baseline cell:
$PY ai-training/scripts/evaluate_model.py --dataset pg --checkpoint ai-pipeline/output/checkpoint-875 \
    --predictions-file $NEW/preds_checkpoint-875_pg.jsonl
$PY ai-training/scripts/evaluate_model.py --dataset spider --max-samples 300 --checkpoint ai-pipeline/output/checkpoint-875 \
    --predictions-file $NEW/preds_checkpoint-875_spider300.jsonl
```

Reports are written to `ai-training/reports/eval_<checkpoint>_<dataset>.json`. `--max-samples`
must match `SPIDER_SAMPLES`, because predictions are matched by id.

Full pipeline on pg_test (linker → generator → validator → corrector). This is the comparison with
**checkpoint-875's 68% EX** (`reports/pipeline_checkpoint-875_chat_pg_v2.json`). It loads the model
on the CPU: about 3 GB RAM and ~30 min. Stop the AI service first, so two copies of the model are not
in RAM at once.

```bash
cd ai-training/scripts
../../ai-pipeline/venv/Scripts/python.exe evaluate_pipeline.py --prompt-style chat \
    --checkpoint ../../ai-pipeline/output/checkpoint-retrain-es \
    --output ../reports/pipeline_checkpoint-retrain-es_chat_pg.json
```

Record the results in `reports/README.md`:

| Model | pg pipeline EX | pg raw EX | Spider EX (first 300) | best step / stopped step |
|---|---|---|---|---|
| checkpoint-875 | 68.0% | from the baseline cell | from the baseline cell | n/a (no early stopping) |
| checkpoint-retrain-es | | | | from `training_summary.json` |

**How to read the numbers.** The template examples use the same demo schema as `pg_test.jsonl`.
None of their questions is an exact or near duplicate of a pg_test question (rapidfuzz ratio
< 90; the highest kept is 86.1). No gold SQL is identical to a pg_test gold either; the 2 that were
identical were dropped. Even so, the model has seen this schema and these query shapes. Report the
pg gain as "in-domain". Spider `test.jsonl` uses unseen databases, so it is the cleaner
generalisation check. The Spider sample is the first 300 questions, which cover only a few
databases. Use `SPIDER_SAMPLES = 0` for the full 1,034 if there is time.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `pg_train.jsonl missing` in the notebook | Run `make_pg_training_data.py` on the laptop and upload the file |
| `refusing to use valid.jsonl` | Correct. Use `valid_v2.jsonl` (the default) |
| `Attempting to unscale FP16 gradients` | `--precision fp32` |
| CUDA out of memory | `--eval-batch-size 1`, then `--max-length 1536` |
| A TypeError about an `SFTConfig` field | Run the smoke test and check the `[config]` lines. `train_lora.py` maps `eval_strategy`/`evaluation_strategy` and `max_length`/`max_seq_length`, and drops fields this TRL version does not know |
| Session disconnected | Run sections 1–4, then section 6 again (`--resume`) |
