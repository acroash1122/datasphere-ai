"""
Evaluation script for the DataSphere Text-to-SQL fine-tuned model.

Metrics:
  - Exact Match (EM): predicted SQL == gold SQL after normalisation
  - Token-level F1: overlap of SQL tokens between prediction and gold

Usage:
  python evaluate_model.py --model_path ../output/checkpoint-875
                           --data_path  ../data/processed/valid.jsonl
                           [--max_samples 200]
                           [--output_file eval_results.json]
"""

import argparse
import json
import re
import sys
from pathlib import Path

import torch
from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
from peft import PeftModel
from tqdm import tqdm


# ── SQL normalisation ─────────────────────────────────────────────────────────

def normalise_sql(sql: str) -> str:
    sql = sql.strip().lower()
    sql = re.sub(r"\s+", " ", sql)          # collapse whitespace
    sql = re.sub(r"[`'\"]", "", sql)        # remove quotes
    sql = sql.rstrip(";")                   # strip trailing semicolon
    return sql


def token_f1(pred: str, gold: str) -> float:
    pred_tokens = set(pred.split())
    gold_tokens = set(gold.split())
    if not gold_tokens:
        return 1.0 if not pred_tokens else 0.0
    common = pred_tokens & gold_tokens
    precision = len(common) / len(pred_tokens) if pred_tokens else 0.0
    recall    = len(common) / len(gold_tokens)
    if precision + recall == 0:
        return 0.0
    return 2 * precision * recall / (precision + recall)


# ── Model loading ─────────────────────────────────────────────────────────────

def load_model(model_path: str):
    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_compute_dtype=torch.float16,
        bnb_4bit_use_double_quant=True,
        bnb_4bit_quant_type="nf4",
    )
    base_model = AutoModelForCausalLM.from_pretrained(
        "Qwen/Qwen2.5-Coder-1.5B-Instruct",
        quantization_config=bnb_config,
        device_map="auto",
    )
    tokenizer = AutoTokenizer.from_pretrained(model_path)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model = PeftModel.from_pretrained(base_model, model_path)
    model.eval()
    return tokenizer, model


# ── Inference ─────────────────────────────────────────────────────────────────

def generate_sql(tokenizer, model, user_content: str, max_new_tokens: int = 160) -> str:
    inputs = tokenizer(user_content, return_tensors="pt").to(model.device)
    with torch.no_grad():
        outputs = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=False,
            pad_token_id=tokenizer.eos_token_id,
        )
    generated = outputs[0][inputs["input_ids"].shape[-1]:]
    sql = tokenizer.decode(generated, skip_special_tokens=True).strip()
    if sql.startswith("```"):
        sql = sql.split("\n", 1)[1].rsplit("```", 1)[0].strip()
    return sql


# ── Evaluation loop ───────────────────────────────────────────────────────────

def evaluate(model_path: str, data_path: str, max_samples: int, output_file: str):
    print(f"Loading model from {model_path} ...")
    tokenizer, model = load_model(model_path)

    print(f"Loading evaluation data from {data_path} ...")
    examples = []
    with open(data_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                examples.append(json.loads(line))

    if max_samples and max_samples < len(examples):
        examples = examples[:max_samples]

    print(f"Evaluating on {len(examples)} examples ...")

    exact_matches = 0
    f1_scores     = []
    results       = []

    for ex in tqdm(examples):
        messages   = ex["messages"]
        gold_sql   = next(m["content"] for m in messages if m["role"] == "assistant")
        user_msg   = next(m["content"] for m in messages if m["role"] == "user")
        system_msg = next((m["content"] for m in messages if m["role"] == "system"), "")

        prompt = f"{system_msg}\n\n{user_msg}\n\nSQL:"
        pred_sql = generate_sql(tokenizer, model, prompt)

        norm_pred = normalise_sql(pred_sql)
        norm_gold = normalise_sql(gold_sql)

        em = int(norm_pred == norm_gold)
        f1 = token_f1(norm_pred, norm_gold)

        exact_matches += em
        f1_scores.append(f1)

        results.append({
            "question":   user_msg[:120],
            "gold_sql":   gold_sql,
            "pred_sql":   pred_sql,
            "exact_match": em,
            "token_f1":   round(f1, 4),
        })

    total     = len(examples)
    em_pct    = exact_matches / total * 100
    avg_f1    = sum(f1_scores) / total * 100

    summary = {
        "total_examples": total,
        "exact_match_pct": round(em_pct, 2),
        "avg_token_f1_pct": round(avg_f1, 2),
        "model_path": model_path,
        "data_path":  data_path,
    }

    print("\n── Evaluation Results ──────────────────────────────")
    print(f"  Total examples : {total}")
    print(f"  Exact Match    : {em_pct:.2f}%  ({exact_matches}/{total})")
    print(f"  Avg Token F1   : {avg_f1:.2f}%")
    print("────────────────────────────────────────────────────\n")

    if output_file:
        with open(output_file, "w", encoding="utf-8") as f:
            json.dump({"summary": summary, "results": results}, f, indent=2, ensure_ascii=False)
        print(f"Full results written to {output_file}")

    return summary


# ── Entry point ───────────────────────────────────────────────────────────────

def parse_args():
    parser = argparse.ArgumentParser(description="Evaluate DataSphere Text-to-SQL model")
    parser.add_argument("--model_path",   default="../output/checkpoint-875",
                        help="Path to the LoRA adapter checkpoint directory")
    parser.add_argument("--data_path",    default="../data/processed/valid.jsonl",
                        help="Path to JSONL evaluation file")
    parser.add_argument("--max_samples",  type=int, default=0,
                        help="Limit number of evaluation examples (0 = all)")
    parser.add_argument("--output_file",  default="eval_results.json",
                        help="Where to write detailed results JSON")
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    evaluate(
        model_path=str(Path(args.model_path).resolve()),
        data_path=str(Path(args.data_path).resolve()),
        max_samples=args.max_samples,
        output_file=args.output_file,
    )
