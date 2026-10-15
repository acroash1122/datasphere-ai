"""
QLoRA retrain of the DataSphere Text-to-SQL adapter with early stopping (plan step 2.6).
Runs on a GPU (Google Colab T4 or better). See ai-training/RETRAIN.md.

Same recipe as the first run (NL2SQL.ipynb / checkpoint-875 adapter_config.json):
  base Qwen/Qwen2.5-Coder-1.5B-Instruct, 4-bit NF4 + double quant, LoRA r=16 alpha=32
  dropout=0.05 on q,k,v,o,gate,up,down proj, lr 2e-4, batch 1 x grad-accum 8,
  paged_adamw_8bit, gradient checkpointing.
What changes:
  - validation = valid_v2.jsonl (5% of Spider TRAIN, split_validation.py) + the held-out
    PostgreSQL template examples. The old valid.jsonl was the test set; this script refuses
    test.jsonl, pg_test.jsonl and valid.jsonl (by name and by the frozen sha256 manifest).
  - eval + save every 50 steps, load_best_model_at_end on eval_loss, EarlyStopping(patience 3),
    up to 2 epochs, save_total_limit 3.
  - training data = train_v2 (Spider targets re-written for PostgreSQL by default) +
    PostgreSQL template examples from pg_train.jsonl, oversampled (default x3).
  - fp16 mixed precision on T4: LoRA weights are kept in fp32 so the GradScaler works
    (the first run hit the fp16 "unscale FP16 gradients" problem and trained in fp32).
  - loss on the SQL completion only (conversational prompt/completion format, same chat
    template as inference); --loss-on all reproduces the old all-token messages training.

Outputs in --output-dir:
  best_adapter/            adapter_config.json, adapter_model.safetensors, tokenizer files,
                           chat_template.jinja  (copy this folder to ai-pipeline/output/<name>/)
  checkpoint-*/            last save_total_limit checkpoints (resumable with --resume)
  loss_curve.png           train vs eval loss, best step and stop step marked
  training_summary.json    best step, best eval loss, stopped step, data mix, versions
  log_history.json         trainer log history

Modes:
  python train_lora.py --dry-run          build datasets + config, print them, exit before any
                                          torch / transformers import (works on a CPU laptop)
  python train_lora.py --output-dir DIR   train (GPU)
  python train_lora.py --predict --adapter DIR/best_adapter --predict-file ../data/processed/pg_test.jsonl \
         --predict-out preds_pg.jsonl     greedy predictions through the AI service's own code
                                          (nl2sql_service.generate_sql), for
                                          evaluate_model.py --predictions-file
"""

import argparse
import dataclasses
import hashlib
import inspect
import json
import math
import os
import random
import re
import sys
import time
from collections import Counter
from pathlib import Path

SCRIPT_DIR    = Path(__file__).resolve().parent
TRAINING_DIR  = SCRIPT_DIR.parent
REPO_DIR      = TRAINING_DIR.parent
PIPELINE_DIR  = REPO_DIR / "ai-pipeline"
PROCESSED_DIR = TRAINING_DIR / "data" / "processed"
MANIFEST_FILE = PROCESSED_DIR / "FROZEN_TEST_SETS.sha256"

BASE_MODEL     = "Qwen/Qwen2.5-Coder-1.5B-Instruct"
TARGET_MODULES = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]
FORBIDDEN_NAMES = {"test.jsonl", "pg_test.jsonl", "valid.jsonl"}   # valid.jsonl == Spider dev == test

SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)


# ── Data ──────────────────────────────────────────────────────────────────────

def read_jsonl(path: Path) -> list:
    with open(path, "r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def frozen_hashes() -> set:
    if not MANIFEST_FILE.exists():
        return set()
    return {line.split()[0] for line in MANIFEST_FILE.read_text(encoding="utf-8").splitlines() if line.strip()}


def guard_not_frozen(path: Path):
    """Never train or select a model on the frozen test sets (or the old leaky valid.jsonl)."""
    if path.name in FORBIDDEN_NAMES:
        raise SystemExit(f"refusing to use {path.name}: it is (or equals) a frozen test set")
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() in frozen_hashes():
        raise SystemExit(f"refusing to use {path}: its sha256 matches FROZEN_TEST_SETS.sha256")


def _check_messages(msgs: list):
    roles = [m["role"] for m in msgs]
    if roles != ["system", "user", "assistant"] or msgs[0]["content"] != SYSTEM_PROMPT:
        raise ValueError(f"unexpected record layout {roles}")
    if not msgs[1]["content"].startswith("Question: ") or "\nSchema:\n" not in msgs[1]["content"]:
        raise ValueError("user message is not 'Question: ...\\nSchema:\\n<DDL>'")


def build_examples(args) -> tuple:
    """Returns (train_msgs, eval_msgs, stats); each item is a [system, user, assistant] list."""
    data_dir = Path(args.data_dir)
    train_path, valid_path = data_dir / args.train_file, data_dir / args.valid_file
    pg_path = data_dir / args.pg_file
    for path in (train_path, valid_path, pg_path):
        guard_not_frozen(path)
    for path in (train_path, valid_path):
        if not path.exists():
            raise SystemExit(f"{path} not found -- run split_validation.py first")

    train_v2, valid_v2 = read_jsonl(train_path), read_jsonl(valid_path)
    pg = []
    if pg_path.exists():
        pg = read_jsonl(pg_path)
    elif args.require_pg:
        raise SystemExit(f"{pg_path} not found -- generate it locally with make_pg_training_data.py "
                         f"(needs the demo DB) and upload it, or pass --no-require-pg")
    else:
        print(f"WARNING: {pg_path.name} not found; training on Spider originals only", file=sys.stderr)

    transpiled = {r["orig_id"]: r for r in pg if r.get("source") == "spider_transpiled"}
    tpl_train = [r for r in pg if r.get("source") == "pg_template" and r.get("split") == "train"]
    tpl_valid = [r for r in pg if r.get("source") == "pg_template" and r.get("split") == "valid"]
    mode = args.spider_target if transpiled else "original"
    counts = Counter()

    def spider(records, side):
        out = []
        for rec in records:
            tx = transpiled.get(rec["id"])
            if mode == "original" or tx is None:
                out.append(rec["messages"])
                counts[f"{side}_spider_original"] += 1
            elif mode == "transpiled":
                out.append(tx["messages"])
                counts[f"{side}_spider_pg"] += 1
            else:                                            # both
                out.append(rec["messages"])
                counts[f"{side}_spider_original"] += 1
                if tx.get("changed"):
                    out.append(tx["messages"])
                    counts[f"{side}_spider_pg_extra"] += 1
        return out

    train = spider(train_v2, "train")
    eval_ = spider(valid_v2, "eval")
    oversample = max(0, args.pg_oversample) if args.pg_templates else 0
    train += [r["messages"] for r in tpl_train] * oversample
    counts["train_pg_template"] = len(tpl_train) * oversample
    if args.pg_templates:
        eval_ += [r["messages"] for r in tpl_valid]
        counts["eval_pg_template"] = len(tpl_valid)

    for msgs in train + eval_:
        _check_messages(msgs)
    train_prompts = {m[1]["content"] for m in train}
    leaked = sum(m[1]["content"] in train_prompts for m in eval_)
    if leaked:
        raise SystemExit(f"{leaked} evaluation prompts also appear in the training data")

    rng = random.Random(args.seed)
    rng.shuffle(train)
    if args.max_train_samples:
        train = train[:args.max_train_samples]
    if args.max_eval_samples:
        eval_ = random.Random(args.seed + 1).sample(eval_, min(args.max_eval_samples, len(eval_)))

    stats = {
        "spider_target": mode,
        "pg_oversample": oversample,
        "train_examples": len(train),
        "eval_examples": len(eval_),
        "pg_template_unique_train": len(tpl_train),
        "pg_template_eval": len(tpl_valid) if args.pg_templates else 0,
        "spider_transpiled_available": len(transpiled),
        "eval_prompts_in_train": leaked,
        "counts": dict(sorted(counts.items())),
        "files": {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                  for p in (train_path, valid_path, pg_path) if p.exists()},
    }
    return train, eval_, stats


def to_rows(examples: list, loss_on: str) -> list:
    """Conversational prompt/completion (loss on the SQL only) or plain messages (all tokens)."""
    if loss_on == "completion":
        return [{"prompt": m[:-1], "completion": m[-1:]} for m in examples]
    return [{"messages": m} for m in examples]


# ── Config (version-tolerant) ─────────────────────────────────────────────────

def training_config(args, sft_fields=None) -> tuple:
    """
    (SFTConfig kwargs, SFTTrainer extra kwargs, notes). sft_fields = names of SFTConfig's
    dataclass fields; None (dry run) assumes current TRL / transformers names.
      eval_strategy (transformers >= 4.41)  vs evaluation_strategy (older)
      max_length    (TRL >= 0.16)           vs max_seq_length (older SFTConfig / SFTTrainer arg)
    """
    fields = sft_fields
    notes = []

    def has(name):
        return fields is None or name in fields

    cfg = {
        "output_dir": args.output_dir,
        "num_train_epochs": args.epochs,
        "per_device_train_batch_size": args.batch_size,
        "per_device_eval_batch_size": args.eval_batch_size,
        "gradient_accumulation_steps": args.grad_accum,
        "learning_rate": args.lr,
        "lr_scheduler_type": "linear",
        "optim": "paged_adamw_8bit",
        "gradient_checkpointing": True,
        "gradient_checkpointing_kwargs": {"use_reentrant": False},
        "logging_steps": args.logging_steps,
        "save_strategy": "steps",
        "save_steps": args.save_steps,
        "eval_steps": args.eval_steps,
        "save_total_limit": args.save_total_limit,
        "load_best_model_at_end": True,
        "metric_for_best_model": "eval_loss",
        "greater_is_better": False,
        "fp16": args.precision == "fp16",
        "bf16": args.precision == "bf16",
        "report_to": "none",
        "seed": args.seed,
        "packing": False,
    }
    if args.warmup_ratio:
        cfg["warmup_ratio"] = args.warmup_ratio          # 0 (the first run's default) is simply omitted
    if has("eval_strategy"):
        cfg["eval_strategy"] = "steps"
    else:
        cfg["evaluation_strategy"] = "steps"
        notes.append("using evaluation_strategy (older transformers)")

    trainer_extra = {}
    if has("max_length"):
        cfg["max_length"] = args.max_length
    elif "max_seq_length" in fields:
        cfg["max_seq_length"] = args.max_length
        notes.append("using max_seq_length (older TRL SFTConfig)")
    else:
        trainer_extra["max_seq_length"] = args.max_length
        notes.append("passing max_seq_length to SFTTrainer (very old TRL)")

    if args.loss_on == "completion":
        if has("completion_only_loss"):
            cfg["completion_only_loss"] = True
        else:
            notes.append("TRL has no completion_only_loss: falling back to messages / all-token loss")
    if fields is not None:
        dropped = [k for k in list(cfg) if k not in fields]
        for k in dropped:
            cfg.pop(k)
        if dropped:
            notes.append(f"not supported by this SFTConfig, dropped: {dropped}")
    if args.save_steps % args.eval_steps:
        raise SystemExit("save_steps must be a multiple of eval_steps for load_best_model_at_end")
    return cfg, trainer_extra, notes


def lora_config_kwargs(args) -> dict:
    return {"r": args.lora_r, "lora_alpha": args.lora_alpha, "lora_dropout": args.lora_dropout,
            "bias": "none", "task_type": "CAUSAL_LM", "target_modules": list(TARGET_MODULES)}


# ── Reporting (no torch needed) ───────────────────────────────────────────────

def _step_of(checkpoint) -> int:
    match = re.search(r"checkpoint-(\d+)", str(checkpoint or ""))
    return int(match.group(1)) if match else None


def summarise_state(log_history: list, best_checkpoint, best_metric, global_step: int, max_steps: int) -> dict:
    evals = [(e["step"], e["eval_loss"]) for e in log_history if "eval_loss" in e]
    best_step = _step_of(best_checkpoint)
    if best_step is None and evals:
        best_step, best_metric = min(evals, key=lambda x: x[1])
    return {
        "best_step": best_step,
        "best_eval_loss": best_metric,
        "best_checkpoint": str(best_checkpoint) if best_checkpoint else None,
        "stopped_step": global_step,
        "max_steps": max_steps,
        "early_stopped": bool(max_steps and global_step < max_steps),
        "eval_points": [{"step": s, "eval_loss": round(l, 5)} for s, l in evals],
    }


def plot_losses(log_history: list, summary: dict, path: Path):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    train = [(e["step"], e["loss"]) for e in log_history if "loss" in e and "eval_loss" not in e]
    evals = [(e["step"], e["eval_loss"]) for e in log_history if "eval_loss" in e]
    fig, ax = plt.subplots(figsize=(9, 5))
    if train:
        ax.plot(*zip(*train), label="train loss", color="#4C78A8", linewidth=1.2, alpha=0.8)
    if evals:
        ax.plot(*zip(*evals), label="eval loss (valid_v2 + pg held-out)", color="#E45756",
                marker="o", linewidth=1.8)
    if summary.get("best_step") is not None:
        ax.axvline(summary["best_step"], color="#54A24B", linestyle="--",
                   label=f"best step {summary['best_step']} (eval {summary['best_eval_loss']:.4f})")
    if summary.get("stopped_step"):
        label = "early stop" if summary.get("early_stopped") else "end of training"
        ax.axvline(summary["stopped_step"], color="#888888", linestyle=":",
                   label=f"{label} at step {summary['stopped_step']}")
    ax.set_xlabel("optimizer step")
    ax.set_ylabel("loss")
    ax.set_title("DataSphere Text-to-SQL QLoRA retrain")
    ax.grid(alpha=0.3)
    ax.legend()
    fig.tight_layout()
    fig.savefig(path, dpi=130)
    plt.close(fig)


# ── Training (GPU) ────────────────────────────────────────────────────────────

def _versions() -> dict:
    out = {}
    for name in ("torch", "transformers", "trl", "peft", "datasets", "bitsandbytes", "accelerate"):
        try:
            out[name] = __import__(name).__version__
        except Exception:                                   # noqa: BLE001
            out[name] = None
    return out


def train(args, train_examples, eval_examples, stats):
    import torch
    import transformers
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, EarlyStoppingCallback
    from trl import SFTConfig, SFTTrainer

    if not torch.cuda.is_available() and not args.allow_cpu:
        raise SystemExit("no CUDA GPU -- run this on Colab (Runtime > Change runtime type > T4 GPU)")
    if args.precision == "bf16" and not torch.cuda.is_bf16_supported():
        raise SystemExit("this GPU has no bf16 (T4): use --precision fp16")

    sft_fields = {f.name for f in dataclasses.fields(SFTConfig)}
    cfg, trainer_extra, notes = training_config(args, sft_fields)
    loss_on = args.loss_on if "completion_only_loss" in cfg or args.loss_on == "all" else "all"
    for note in notes:
        print(f"[config] {note}")

    compute_dtype = torch.bfloat16 if args.precision == "bf16" else torch.float16
    tokenizer = AutoTokenizer.from_pretrained(args.base_model)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"

    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_compute_dtype=compute_dtype,
                             bnb_4bit_use_double_quant=True, bnb_4bit_quant_type="nf4")
    dtype_kw = "dtype" if "dtype" in inspect.signature(AutoModelForCausalLM.from_pretrained).parameters \
        or int(transformers.__version__.split(".")[0]) >= 5 else "torch_dtype"
    model = AutoModelForCausalLM.from_pretrained(
        args.base_model, quantization_config=bnb, device_map={"": 0} if torch.cuda.is_available() else None,
        **{dtype_kw: compute_dtype})
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(
        model, use_gradient_checkpointing=True, gradient_checkpointing_kwargs={"use_reentrant": False})
    model = get_peft_model(model, LoraConfig(**lora_config_kwargs(args)))
    # fp16 AMP cannot unscale fp16 gradients: trainable (LoRA) weights must be fp32
    for param in model.parameters():
        if param.requires_grad and param.dtype != torch.float32:
            param.data = param.data.float()
    model.print_trainable_parameters()

    train_ds = Dataset.from_list(to_rows(train_examples, loss_on))
    eval_ds = Dataset.from_list(to_rows(eval_examples, loss_on))
    trainer_params = inspect.signature(SFTTrainer.__init__).parameters
    tok_kw = "processing_class" if "processing_class" in trainer_params else "tokenizer"
    trainer = SFTTrainer(
        model=model, args=SFTConfig(**cfg), train_dataset=train_ds, eval_dataset=eval_ds,
        callbacks=[EarlyStoppingCallback(early_stopping_patience=args.patience)],
        **{tok_kw: tokenizer}, **trainer_extra)

    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    run_config = {"args": vars(args), "sft_config": cfg, "lora": lora_config_kwargs(args), "loss_on": loss_on,
                  "data": stats, "versions": _versions(), "config_notes": notes}
    (out_dir / "run_config.json").write_text(json.dumps(run_config, indent=2, default=str), encoding="utf-8")

    resume = None
    if args.resume and any(out_dir.glob("checkpoint-*")):
        resume = True
        print("[train] resuming from the latest checkpoint in", out_dir)
    started = time.time()
    trainer.train(resume_from_checkpoint=resume)
    train_seconds = time.time() - started

    state = trainer.state
    history = list(state.log_history)                       # before evaluate() appends its own entry
    summary = summarise_state(history, state.best_model_checkpoint, state.best_metric,
                              state.global_step, state.max_steps)
    final_eval = trainer.evaluate()                          # the best model is loaded at this point
    summary["reloaded_best_eval_loss"] = final_eval.get("eval_loss")

    best_dir = out_dir / "best_adapter"
    trainer.model.save_pretrained(best_dir)
    tokenizer.save_pretrained(best_dir)
    if not (best_dir / "chat_template.jinja").exists() and getattr(tokenizer, "chat_template", None):
        (best_dir / "chat_template.jinja").write_text(tokenizer.chat_template, encoding="utf-8")
    saved = json.loads((best_dir / "adapter_config.json").read_text(encoding="utf-8"))
    assert sorted(saved["target_modules"]) == sorted(TARGET_MODULES), saved["target_modules"]

    (out_dir / "log_history.json").write_text(json.dumps(history, indent=1), encoding="utf-8")
    plot_losses(history, summary, out_dir / "loss_curve.png")
    summary.update({
        "best_adapter_dir": str(best_dir),
        "best_adapter_files": sorted(p.name for p in best_dir.iterdir()),
        "train_minutes": round(train_seconds / 60, 1),
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
        "loss_on": loss_on,
        "data": stats,
        "versions": _versions(),
        "note": "eval loss is on valid_v2 (5% of Spider train) + held-out pg templates; "
                "it is NOT comparable with the old run's eval_loss (that was on the test set, all tokens)",
    })
    (out_dir / "training_summary.json").write_text(json.dumps(summary, indent=2, default=str), encoding="utf-8")
    print(json.dumps({k: summary[k] for k in ("best_step", "best_eval_loss", "stopped_step", "max_steps",
                                              "early_stopped", "train_minutes")}, indent=2))
    print(f"Best adapter: {best_dir}")
    return summary


# ── Predictions for evaluate_model.py --predictions-file ──────────────────────

def predict(args):
    """Greedy predictions with the app's own generation code; scored later where the DBs are."""
    sys.path.insert(0, str(SCRIPT_DIR))
    from evaluate_model import Generator, load_records, split_user_content

    records = load_records(Path(args.predict_file), args.max_samples)
    out_path = Path(args.predict_out)
    done = set()
    if out_path.exists():
        done = {json.loads(l)["id"] for l in out_path.read_text(encoding="utf-8").splitlines() if l.strip()}
    generator = Generator(Path(args.adapter), "auto", "bfloat16", args.max_new_tokens)
    todo = [r for r in records if r["id"] not in done]
    print(f"{len(records)} records, {len(done)} already predicted, {len(todo)} to go -> {out_path}")
    started = time.time()
    with open(out_path, "a", encoding="utf-8") as f:
        for idx, rec in enumerate(todo, start=1):
            question, ddl = split_user_content(rec)
            pred = generator.generate(question, ddl)
            f.write(json.dumps({"id": rec["id"], "pred_sql": pred["pred_sql"], "raw": pred.get("raw"),
                                "latency_s": pred["latency_s"], "device": pred["device"]},
                               ensure_ascii=False) + "\n")
            f.flush()
            if idx % 25 == 0 or idx == len(todo):
                print(f"  {idx}/{len(todo)}  {(time.time() - started) / idx:.2f} s/question")
    print(f"backend: {generator.backend}, device: {generator.device}")


# ── CLI ───────────────────────────────────────────────────────────────────────

def parse_args(argv=None):
    p = argparse.ArgumentParser(description="QLoRA retrain with early stopping (Colab GPU)")
    p.add_argument("--dry-run", action="store_true", help="build datasets + config, print, exit (no model)")
    p.add_argument("--data-dir", default=str(PROCESSED_DIR))
    p.add_argument("--train-file", default="train_v2.jsonl")
    p.add_argument("--valid-file", default="valid_v2.jsonl")
    p.add_argument("--pg-file", default="pg_train.jsonl")
    p.add_argument("--require-pg", action=argparse.BooleanOptionalAction, default=True,
                   help="fail when pg_train.jsonl is missing (default on)")
    p.add_argument("--spider-target", choices=("transpiled", "original", "both"), default="transpiled",
                   help="Spider SQL targets: PostgreSQL re-writes from pg_train.jsonl (default), the original "
                        "SQLite, or both (originals + the re-writes that differ)")
    p.add_argument("--pg-templates", action=argparse.BooleanOptionalAction, default=True)
    p.add_argument("--pg-oversample", type=int, default=3, help="repeat each PostgreSQL template example N times")
    p.add_argument("--max-train-samples", type=int, default=0, help="debug: cap training examples")
    p.add_argument("--max-eval-samples", type=int, default=0, help="debug: cap evaluation examples")
    p.add_argument("--output-dir", default=str(TRAINING_DIR / "runs" / "retrain-es"))
    p.add_argument("--base-model", default=os.getenv("BASE_MODEL_NAME", BASE_MODEL))
    p.add_argument("--epochs", type=float, default=2)
    p.add_argument("--lr", type=float, default=2e-4)
    p.add_argument("--warmup-ratio", type=float, default=0.0)
    p.add_argument("--batch-size", type=int, default=1)
    p.add_argument("--eval-batch-size", type=int, default=4)
    p.add_argument("--grad-accum", type=int, default=8)
    p.add_argument("--max-length", type=int, default=2048,
                   help="tokens; 1024 (TRL default, first run) would cut the SQL off the ~1-2%% longest Spider prompts")
    p.add_argument("--eval-steps", type=int, default=50)
    p.add_argument("--save-steps", type=int, default=50)
    p.add_argument("--logging-steps", type=int, default=10)
    p.add_argument("--save-total-limit", type=int, default=3)
    p.add_argument("--patience", type=int, default=3)
    p.add_argument("--lora-r", type=int, default=16)
    p.add_argument("--lora-alpha", type=int, default=32)
    p.add_argument("--lora-dropout", type=float, default=0.05)
    p.add_argument("--precision", choices=("fp16", "bf16", "fp32"), default="fp16",
                   help="fp16 on T4; bf16 on A100/L4; fp32 = the first run's fp16=False/bf16=False")
    p.add_argument("--loss-on", choices=("completion", "all"), default="completion")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--resume", action="store_true", help="continue from the newest checkpoint in --output-dir")
    p.add_argument("--allow-cpu", action="store_true", help=argparse.SUPPRESS)
    # prediction mode
    p.add_argument("--predict", action="store_true", help="generate predictions instead of training")
    p.add_argument("--adapter", default=None, help="adapter dir for --predict")
    p.add_argument("--predict-file", default=None, help="test file for --predict (e.g. test.jsonl, pg_test.jsonl)")
    p.add_argument("--predict-out", default=None, help="predictions .jsonl (appends / resumes)")
    p.add_argument("--max-samples", type=int, default=0, help="--predict: first N records (0 = all)")
    p.add_argument("--max-new-tokens", type=int, default=256)
    return p.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    if args.predict:
        if not (args.adapter and args.predict_file and args.predict_out):
            raise SystemExit("--predict needs --adapter, --predict-file and --predict-out")
        return predict(args)

    train_examples, eval_examples, stats = build_examples(args)
    steps_per_epoch = math.ceil(len(train_examples) / (args.batch_size * args.grad_accum))
    max_steps = math.ceil(steps_per_epoch * args.epochs)
    print("== data ==")
    print(json.dumps(stats, indent=2))
    print(f"steps/epoch {steps_per_epoch}, max steps {max_steps} ({args.epochs} epochs), "
          f"evaluations up to {max_steps // args.eval_steps} (every {args.eval_steps} steps, "
          f"early stop after {args.patience} without improvement)")

    if args.dry_run:
        cfg, extra, notes = training_config(args, None)
        sample = to_rows(train_examples[:1], args.loss_on)[0]
        chars = sorted(sum(len(m["content"]) for m in ex) for ex in train_examples)
        print("== SFTConfig (field names resolved against the installed TRL at run time) ==")
        print(json.dumps(cfg, indent=2))
        print("== LoRA ==")
        print(json.dumps(lora_config_kwargs(args), indent=2))
        print(f"== first training row ({args.loss_on} format) ==")
        print(json.dumps(sample, ensure_ascii=False)[:800])
        print(f"prompt+SQL length (chars): median {chars[len(chars) // 2]}, p99 {chars[int(len(chars) * 0.99)]}, "
              f"max {chars[-1]} (~3.5 chars/token; --max-length {args.max_length} tokens)")
        print("DRY RUN OK: no model loaded")
        return {"dry_run": True, "stats": stats, "config": cfg}
    return train(args, train_examples, eval_examples, stats)


if __name__ == "__main__":
    main()
