"""
Renders SDD Figure 4.1 (training vs evaluation loss of the NL2SQL LoRA run) from the
real trainer_state.json of checkpoint-875.

    ai-pipeline/venv/Scripts/python.exe docs/sdd/make_loss_curve.py

Input : ai-pipeline/output/checkpoint-875/trainer_state.json
Output: docs/sdd/fig_loss_curve.png  (300 dpi, white background, for print)

Note for the caption: the evaluation set used during training was valid.jsonl, which is
the Spider dev split (identical prompts to test.jsonl). The orange curve is therefore a
held-out-from-training curve, not a clean validation curve; see SDD_4_2_RESULTS.md.
"""
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]          # datasphere-ai/
STATE = ROOT / "ai-pipeline" / "output" / "checkpoint-875" / "trainer_state.json"
OUT = Path(__file__).resolve().parent / "fig_loss_curve.png"

TRAIN_COLOR = "#2a78d6"     # categorical slot 1 (blue)
EVAL_COLOR = "#eb6834"      # categorical slot 2 (orange)
INK = "#0b0b0b"
INK_2 = "#52514e"
GRID = "#e4e3df"


def main():
    state = json.loads(STATE.read_text(encoding="utf-8"))
    log = state["log_history"]
    train = [(e["step"], e["loss"]) for e in log if "loss" in e]
    evals = [(e["step"], e["eval_loss"]) for e in log if "eval_loss" in e]
    best_step, best_loss = min(evals, key=lambda p: p[1])

    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10})
    fig, ax = plt.subplots(figsize=(7.2, 4.0), dpi=300)
    fig.patch.set_facecolor("white")
    ax.set_facecolor("white")

    ax.plot(*zip(*train), color=TRAIN_COLOR, linewidth=2, label="Training loss (every 25 steps)")
    ax.plot(*zip(*evals), color=EVAL_COLOR, linewidth=2, linestyle="--", marker="o",
            markersize=6, markeredgecolor="white", markeredgewidth=1.5,
            label="Evaluation loss (every 200 steps)")

    # Direct labels at the line ends (identity is not colour-only)
    ax.annotate(f"train {train[-1][1]:.3f}", xy=train[-1], xytext=(6, -2),
                textcoords="offset points", color=INK_2, fontsize=9, va="center")
    ax.annotate(f"eval {evals[-1][1]:.3f}", xy=evals[-1], xytext=(6, 0),
                textcoords="offset points", color=INK_2, fontsize=9, va="center")
    ax.annotate(f"lowest eval loss {best_loss:.3f}\n(step {best_step})",
                xy=(best_step, best_loss), xytext=(30, -38), textcoords="offset points",
                color=INK, fontsize=9,
                arrowprops={"arrowstyle": "-", "color": INK_2, "linewidth": 0.8})

    ax.set_xlabel("Training step (1 epoch = 875 optimiser steps)", color=INK)
    ax.set_ylabel("Cross-entropy loss", color=INK)
    ax.set_xlim(0, 960)
    ax.set_ylim(0, max(l for _, l in evals + train) * 1.1)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    for side in ("left", "bottom"):
        ax.spines[side].set_color(INK_2)
    ax.tick_params(colors=INK_2)
    ax.legend(frameon=False, loc="center right", bbox_to_anchor=(1.0, 0.55), labelcolor=INK)
    ax.set_title("NL2SQL LoRA fine-tuning: Qwen2.5-Coder-1.5B, checkpoint-875",
                 loc="left", color=INK, fontsize=11)

    fig.tight_layout()
    fig.savefig(OUT, facecolor="white")
    print(f"wrote {OUT}")
    print(f"train points={len(train)} eval points={len(evals)} best eval={best_loss:.4f} @ step {best_step}")


if __name__ == "__main__":
    main()
