"""Per-request, monotonic Mongo planner timings; no prompt/output/error data."""
import json
import logging
import time
from contextlib import contextmanager

STAGES = frozenset({"model_slot_ms", "model_load_wait_ms", "prompt_prepare_ms", "generation_ms", "plan_parse_ms"})
OUTCOMES = frozenset({"planned", "no_plan", "busy", "timeout", "invalid_output", "error"})
logger = logging.getLogger("uvicorn.error")


class MongoPlannerTiming:
    def __init__(self, trace_id=None):
        self.trace_id = trace_id
        self.started = time.monotonic()
        self.durations = {}

    @contextmanager
    def stage(self, name):
        if name not in STAGES:
            raise ValueError("Unknown Mongo planner timing stage")
        started = time.monotonic()
        try:
            yield
        finally:
            self.durations[name] = round((time.monotonic() - started) * 1000, 2)

    def snapshot(self):
        return {**self.durations, "total_ms": round((time.monotonic() - self.started) * 1000, 2)}

    def headers(self):
        return {"X-Mongo-Planner-Timing": json.dumps(self.snapshot(), separators=(",", ":"))}

    def finish(self, outcome):
        logger.info("%s", json.dumps({"event": "mongo_model_timing", "trace_id": self.trace_id,
                    "outcome": outcome if outcome in OUTCOMES else "error", "durations_ms": self.snapshot()}))
