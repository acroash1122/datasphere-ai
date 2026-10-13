import os
import re
import time
from typing import Optional, Union

import torch

from model_loader import load_model
from utils.schema_formatter import format_schema_as_ddl


# ── Training prompt format ────────────────────────────────────────────────────
# Must stay byte-identical to ai-training/scripts/prepare_spider.py (and
# prepare_bird.py). The adapter only learned this exact system + user layout;
# any drift at inference costs accuracy.

TRAIN_SYSTEM_PROMPT = (
    "You are DataSphere Text-to-SQL model. Generate only safe SELECT SQL "
    "using the provided schema. Do not generate INSERT, UPDATE, DELETE, DROP, "
    "ALTER, TRUNCATE, CREATE, or GRANT. Return only SQL."
)

DEFAULT_MAX_NEW_TOKENS = 256


def _max_new_tokens() -> int:
    try:
        return max(16, int(os.getenv("MAX_NEW_TOKENS", DEFAULT_MAX_NEW_TOKENS)))
    except ValueError:
        return DEFAULT_MAX_NEW_TOKENS


def build_user_content(question: str, schema_ddl: str) -> str:
    """Training layout: 'Question: <q>\\nSchema:\\n<DDL>'."""
    return f"Question: {question}\nSchema:\n{schema_ddl}"


def build_messages(question: str, schema_json: Union[dict, str],
                   correction: Optional[dict] = None) -> list:
    """
    Chat messages in the training format.
    schema_json  cached schema dict (rendered to DDL) or a pre-rendered DDL string
                 (e.g. the schema linker's pruned schema).
    correction   {previous_sql, errors:[...]} from the validator; appends a short
                 retry instruction to the user message. Ignored when it carries no
                 previous_sql (so a stray planner dict cannot corrupt the prompt).
    """
    schema_ddl = schema_json if isinstance(schema_json, str) else format_schema_as_ddl(schema_json or {})
    user_content = build_user_content(question.strip(), schema_ddl)

    if correction and correction.get("previous_sql"):
        errors = correction.get("errors") or []
        if isinstance(errors, str):
            errors = [errors]
        error_text = "; ".join(str(e) for e in errors) or "unknown error"
        user_content += (
            f"\nPrevious SQL: {correction['previous_sql']}"
            f"\nIt failed validation: {error_text}"
            "\nReturn a corrected SQL query."
        )

    return [
        {"role": "system", "content": TRAIN_SYSTEM_PROMPT},
        {"role": "user",   "content": user_content},
    ]


# ── Output cleaning ───────────────────────────────────────────────────────────
# Only cosmetic clean-up. Safety is the validator's job, so anything that might be
# a destructive second statement is passed through untouched for it to BLOCK.

_FENCE_RE      = re.compile(r"```[ \t]*(?:sql|postgresql|postgres|psql|pgsql)?", re.IGNORECASE)
_LABEL_RE      = re.compile(r"^\s*(?:sql\s*query|sqlquery|sql|query|answer|postgresql)\s*:\s*", re.IGNORECASE)
_STMT_START_RE = re.compile(
    r"^[ \t]*(?:\(|(?:SELECT|WITH|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|"
    r"REVOKE|MERGE|COPY|CALL|DO|EXPLAIN|VALUES|TABLE|SHOW|SET|RESET|BEGIN|COMMIT|"
    r"ROLLBACK|VACUUM|LOCK|EXECUTE|PREPARE|REFRESH|COMMENT|REINDEX|CLUSTER)\b(?!\s*:))",
    re.IGNORECASE | re.MULTILINE,
)
_INLINE_SQL_RE = re.compile(r":\s*(?=(?:SELECT|WITH)\b)", re.IGNORECASE)
_PROSE_RE      = re.compile(
    r"^[ \t]*[*#>]*[ \t]*(?:"
    r"(?:this|the|note|explanation|here|it|in\s+this|above|below|these|i|we|assuming)"
    r"(?=[ \t]*:|[ \t]+[A-Za-z])"
    r"|(?:output|result|results|answer|notes?)[ \t]*:)",   # label-like words only with ':'
    re.IGNORECASE,
)
_READ_STARTERS = {"select", "with", "values", "table", "explain", "("}
_WRITE_WORD_RE = re.compile(
    r"\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|MERGE|COPY|CALL|EXECUTE)\b"
)


def _split_statements(text: str) -> list:
    """Split on ';' outside quotes and comments. Returns trimmed, non-empty parts."""
    parts, buf, i, n = [], [], 0, len(text)
    quote = None
    while i < n:
        ch = text[i]
        if quote:
            buf.append(ch)
            if ch == quote:
                quote = None
        elif ch in ("'", '"'):
            quote = ch
            buf.append(ch)
        elif ch == "-" and text.startswith("--", i):
            end = text.find("\n", i)
            end = n if end == -1 else end
            buf.append(text[i:end])
            i = end
            continue
        elif ch == ";":
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
        i += 1
    parts.append("".join(buf))
    return [p.strip() for p in parts if p.strip()]


def _strip_literals(text: str) -> str:
    text = re.sub(r"'(?:[^']|'')*'", "''", text)
    return re.sub(r"--[^\n]*", "", text)


def _is_dangerous_segment(segment: str) -> bool:
    """True when a trailing segment could be a write/DDL statement."""
    body = _strip_literals(segment).strip()
    first = re.match(r"\(|[A-Za-z_]+", body)
    word = first.group(0).lower() if first else ""
    if _STMT_START_RE.match(body):
        if word not in _READ_STARTERS:
            return True                                     # e.g. DROP / delete / SET ROLE
        return bool(_WRITE_WORD_RE.search(body.upper()))    # WITH d AS (DELETE ...) SELECT
    # Prose: only an upper-case SQL write keyword counts ("... then DROP TABLE x")
    return bool(_WRITE_WORD_RE.search(body))


def _is_prose_line(line: str) -> bool:
    """A sentence-like line: prose opener plus sentence punctuation or no SQL symbols."""
    if not _PROSE_RE.match(line):
        return False
    stripped = line.strip().rstrip("*").strip()
    if stripped.endswith((".", ":", "!", "?")):
        return True
    return len(stripped.split()) >= 4 and not re.search(r"[,()=<>*'\"]", stripped)


def _strip_trailing_prose(statement: str) -> str:
    lines = statement.splitlines()
    for idx, line in enumerate(lines[1:], start=1):
        if _is_prose_line(line):
            lines = lines[:idx]
            break
    return "\n".join(lines).strip()


def clean_sql(raw: str) -> str:
    """
    Turn raw model output into one SQL statement:
      - strips markdown fences and leading 'SQL:' style labels / intro prose
      - keeps the first statement and drops trailing explanation or extra SELECTs
      - if any later statement looks destructive, returns the whole stacked text
        unchanged so the validator sees (and BLOCKS) it instead of it vanishing
    """
    if not raw:
        return ""
    text = _FENCE_RE.sub("", raw).strip()
    if len(text) > 1 and text[0] == "`" and text[-1] == "`":
        text = text.strip("`").strip()
    text = _LABEL_RE.sub("", text, count=1)

    # Drop introductory prose ("Here is the query:") before the first statement
    start = _STMT_START_RE.search(text)
    if start:
        text = text[start.start():]
    else:
        inline = _INLINE_SQL_RE.search(text)
        if inline:
            text = text[inline.end():]
    text = text.strip()

    segments = _split_statements(text)
    if not segments:
        return ""
    first = _strip_trailing_prose(segments[0])
    if any(_is_dangerous_segment(s) for s in [first] + segments[1:]):
        return text

    return first


# ── SQL Generator ─────────────────────────────────────────────────────────────

def generate_sql(question: str, schema_json: Union[dict, str],
                 correction: Optional[dict] = None) -> dict:
    """
    Runs the fine-tuned model once (greedy) with the training chat template.
    Returns {sql, latency_ms, raw}: `sql` is clean_sql(raw), `raw` the decoded
    new tokens only.
    """
    tokenizer, model = load_model()

    messages = build_messages(question, schema_json, correction)
    prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    # The template already contains every special token the model saw in training
    inputs = tokenizer(prompt, return_tensors="pt", add_special_tokens=False).to(model.device)

    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id
    started = time.perf_counter()
    with torch.inference_mode():
        outputs = model.generate(
            **inputs,
            max_new_tokens=_max_new_tokens(),
            do_sample=False,
            pad_token_id=pad_id,
        )
    latency_ms = int((time.perf_counter() - started) * 1000)

    new_tokens = outputs[0][inputs["input_ids"].shape[-1]:]
    raw = tokenizer.decode(new_tokens, skip_special_tokens=True).strip()

    return {"sql": clean_sql(raw), "latency_ms": latency_ms, "raw": raw}
