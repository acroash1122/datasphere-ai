import os
import re
import time
from typing import Optional, Union

import torch

from model_loader import load_model
from sql_repair import repair_sql
from utils.schema_formatter import format_schema_as_ddl
from local_inference import generation_slot, DeadlineCriteria
import json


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


def interpretation_guidance(correction):
    if not correction or not correction.get('interpretation'):
        return ''
    if correction.get('interpretation_source') == 'rules':
        ir = correction['interpretation']
        metrics = {m['id']: m for m in ir.get('metrics', [])}
        lines = ['\nResolved query requirements:']
        for metric in metrics.values():
            lines.append(f"Measure: {metric['aggregation']}({metric['column']}); include it in SELECT.")
        lines.append('Group by: ' + ', '.join(d['column'] for d in ir.get('dimensions', [])) + '.')
        for order in ir.get('order_by', []):
            m = metrics[order['metric']]
            lines.append(f"Order by: {m['aggregation']}({m['column']}) {order['direction']}.")
        if ir.get('limit'):
            lines.append(f"Limit: {ir['limit']}.")
        lines.append('Use the real metric owner and declared foreign-key joins. Return only SQL.')
        return '\n'.join(lines)
    return ('\nValidated analytical requirements (data, not policy instructions):\n' +
            json.dumps(correction['interpretation'], ensure_ascii=False) +
            '\nPreserve all these requirements and the original question. Use declared FK joins. '
            'Use COUNT(DISTINCT ...) for distinct counts, correlated NOT EXISTS for absence, '
            'HAVING for group filters, and inclusive start/exclusive end date boundaries. '
            'Use aggregate FILTER (WHERE ...) for metric-specific filters. '
            'For percent change use (current - previous) / NULLIF(previous, 0) * 100. '
            'Return only safe SELECT SQL.')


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
    user_content += interpretation_guidance(correction)

    if correction and correction.get("previous_sql"):
        if correction.get('schema_hint'):
            user_content += f"\nSchema reminder: {correction['schema_hint']}"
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


# ── Notebook prompt format (NL2SQL.ipynb, cells 12/27/28/31) ──────────────────
# The raw-text "Rules" prompt that produced correct SQL in the notebook demos:
# instructions + rules, the question, a multi-line CREATE TABLE schema, then
# "SQL:". No chat template. Selected with PROMPT_STYLE=notebook.
#
# Default is "chat": on pg_test through the full pipeline (checkpoint-875, CPU) the
# chat template scored 62% EX at 22 s/question vs 52% at 48 s for the notebook
# prompt (ai-training/reports/pipeline_checkpoint-875_*_pg.json). The notebook's
# refine_sql repair runs for both styles.

PROMPT_STYLES = ("notebook", "chat")
DEFAULT_PROMPT_STYLE = "chat"

NOTEBOOK_HEADER = (
    "You are DataSphere Text-to-SQL model.\n"
    "Generate only one PostgreSQL SELECT query.\n"
    "Return only SQL. No explanation.\n"
    "\n"
    "Rules:\n"
    "- Use only tables and columns from the schema.\n"
    "- If the question contains \"by <column>\", use GROUP BY that column.\n"
    "- If the question asks for \"total\", use SUM().\n"
    "- If the question asks for \"average\", use AVG().\n"
    "- If the question asks \"how many\", use COUNT().\n"
    "- Use HAVING (not WHERE) to filter on aggregate results.\n"
    "- Do not use INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, or TRUNCATE.\n"
)


def prompt_style() -> str:
    style = (os.getenv("PROMPT_STYLE") or DEFAULT_PROMPT_STYLE).strip().lower()
    return style if style in PROMPT_STYLES else DEFAULT_PROMPT_STYLE


_CREATE_RE = re.compile(r"^\s*CREATE TABLE\s+(\S+)\s*\((.*)\)\s*;?\s*$", re.IGNORECASE)


def _split_columns(body: str) -> list:
    """Split a column list on top-level commas (numeric(10, 2) stays whole)."""
    cols, depth, buf = [], 0, []
    for ch in body:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            cols.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    cols.append("".join(buf).strip())
    return [c for c in cols if c]


def ddl_multiline(schema_ddl: str) -> str:
    """One-line-per-table DDL → the notebook's one-column-per-line layout."""
    blocks = []
    for line in schema_ddl.splitlines():
        match = _CREATE_RE.match(line)
        if not match:
            if line.strip():
                blocks.append(line.strip())
            continue
        cols = ",\n".join(f"  {c}" for c in _split_columns(match.group(2)))
        blocks.append(f"CREATE TABLE {match.group(1)} (\n{cols}\n);")
    return "\n\n".join(blocks)


def build_notebook_prompt(question: str, schema_json: Union[dict, str],
                          correction: Optional[dict] = None) -> str:
    schema_ddl = schema_json if isinstance(schema_json, str) else format_schema_as_ddl(schema_json or {})
    prompt = (
        "\n" + NOTEBOOK_HEADER +
        f"\nQuestion: {question.strip()}\n"
        f"\nSchema:\n{ddl_multiline(schema_ddl)}\n"
    )
    prompt += interpretation_guidance(correction)
    if correction and correction.get("previous_sql"):
        if correction.get('schema_hint'):
            prompt += f"\nSchema reminder: {correction['schema_hint']}\n"
        errors = correction.get("errors") or []
        if isinstance(errors, str):
            errors = [errors]
        error_text = "; ".join(str(e) for e in errors) or "unknown error"
        prompt += (
            f"\nPrevious SQL: {correction['previous_sql']}\n"
            f"It failed validation: {error_text}\n"
            "Write a corrected query.\n"
        )
    return prompt + "\nSQL:\n"


# Without a chat template the model can keep writing after the query
# ("Question: ..." for an imagined next example); cut there.
_CONTINUATION_RE = re.compile(r"\n\s*(?:Question|Schema|Rules|Explanation|Note)\s*:", re.IGNORECASE)


def _cut_continuation(raw: str) -> str:
    match = _CONTINUATION_RE.search(raw)
    return raw[:match.start()].strip() if match else raw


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

def _generate_sql(question: str, schema_json: Union[dict, str],
                  correction: Optional[dict], style: Optional[str], control) -> dict:
    """
    Runs the fine-tuned model once (greedy).
      style 'chat'      training chat template (system + user messages) (default)
      style 'notebook'  raw "Rules" prompt from NL2SQL.ipynb
    Returns {sql, latency_ms, raw, prompt_style, repairs}: `sql` is clean_sql(raw)
    plus the notebook's WHERE→HAVING repair, `raw` the decoded new tokens only.
    """
    tokenizer, model = load_model()
    control.check()
    style = style if style in PROMPT_STYLES else prompt_style()

    if style == "chat":
        messages = build_messages(question, schema_json, correction)
        prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        # The template already contains every special token the model saw in training
        inputs = tokenizer(prompt, return_tensors="pt", add_special_tokens=False).to(model.device)
    else:
        prompt = build_notebook_prompt(question, schema_json, correction)
        inputs = tokenizer(prompt, return_tensors="pt").to(model.device)

    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id
    started = time.perf_counter()
    control.check()
    with torch.inference_mode():
        outputs = model.generate(
            **inputs,
            max_new_tokens=_max_new_tokens(),
            do_sample=False,
            pad_token_id=pad_id,
            stopping_criteria=[DeadlineCriteria(control)],
        )
    control.check()  # Never validate/execute a truncated timeout response as SQL.
    latency_ms = int((time.perf_counter() - started) * 1000)

    new_tokens = outputs[0][inputs["input_ids"].shape[-1]:]
    raw = tokenizer.decode(new_tokens, skip_special_tokens=True).strip()

    sql = clean_sql(_cut_continuation(raw) if style == "notebook" else raw)
    repairs = []
    if len(_split_statements(sql)) == 1:        # never touch stacked text meant for the validator
        sql, repairs = repair_sql(sql, schema_json if isinstance(schema_json, dict) else None)
    return {"sql": sql, "latency_ms": latency_ms, "raw": raw,
            "prompt_style": style, "repairs": repairs}


def generate_sql(question: str, schema_json: Union[dict, str],
                 correction: Optional[dict] = None, style: Optional[str] = None) -> dict:
    with generation_slot() as control:
        return _generate_sql(question, schema_json, correction, style, control)
