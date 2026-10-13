import asyncio
from typing import Optional, Union

from nl2sql_service import generate_sql

# ── Generator Agent ───────────────────────────────────────────────────────────
# Thin async wrapper around the fine-tuned Qwen model. generate_sql() is blocking
# (tens of seconds on CPU), so it runs in a worker thread to keep the FastAPI
# event loop free for /health and other requests.

async def run_generator_agent(question: str, schema_json: Union[dict, str],
                              correction: Optional[dict] = None) -> dict:
    """
    schema_json  the PRUNED schema from the planner (dict or DDL string).
    correction   {previous_sql, errors} on a retry, else None.
    Returns {sql, latency_ms, raw}. Raises if the model is unavailable.
    """
    result = await asyncio.to_thread(generate_sql, question, schema_json, correction)
    if not isinstance(result, dict):            # defensive: older/mocked string return
        result = {"sql": str(result or ""), "latency_ms": 0, "raw": str(result or "")}
    result.setdefault("latency_ms", 0)
    result["sql"] = (result.get("sql") or "").strip()
    return result
