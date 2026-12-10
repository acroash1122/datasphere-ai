const { performance } = require('node:perf_hooks');
const logger = require('../config/logger');

const STAGES = new Set(['planning_ms', 'validation_compile_ms', 'execution_ms', 'upstream_request_ms']);
const PYTHON_STAGES = new Set(['model_slot_ms', 'model_load_wait_ms', 'prompt_prepare_ms', 'generation_ms', 'plan_parse_ms', 'total_ms']);
function safePythonTiming(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const safe = Object.fromEntries(Object.entries(value).filter(([key, ms]) =>
    PYTHON_STAGES.has(key) && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0));
  return Object.keys(safe).length ? safe : undefined;
}
function readMongoTimingHeader(headers) {
  const raw = headers?.['x-mongo-planner-timing'];
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  try { return safePythonTiming(JSON.parse(raw)); } catch { return undefined; }
}

const PATHS = new Set(['direct_rule', 'structured_rule', 'qwen']);
const OUTCOMES = new Set(['executed', 'clarify', 'planner_failed', 'compilation_rejected', 'constraint_rejected', 'unsupported', 'connection_changed', 'execution_failed', 'error']);
const FAILURES = new Set(['timeout', 'model_busy', 'auth_configuration', 'service_unreachable', 'upstream_error', 'no_plan', 'ambiguous', 'invalid_plan', 'connection_changed', 'execution_error', 'internal_error', 'constraint_mismatch', 'unsupported_operation']);

// Exactly one safe, structured log per request reaching MongoDB planning.
// All durations use a monotonic clock. No questions, plans, or error objects.
function createMongoTiming(traceId, startedAt = performance.now()) {
  const durations = {};
  let path = 'direct_rule';
  let finished = false;
  let pythonDurations;
  return {
    path(value) { if (PATHS.has(value)) path = value; },
    python(value) { pythonDurations = safePythonTiming(value); },
    start(stage) {
      if (!STAGES.has(stage)) throw new Error('Unknown MongoDB timing stage.');
      const start = performance.now();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        durations[stage] = Math.round((performance.now() - start) * 100) / 100;
      };
    },
    finish(outcome, failureCategory, upstreamStatus) {
      if (finished) return;
      finished = true;
      logger.info('MongoDB request timing', {
        event: 'mongo_request_timing', trace_id: traceId, planner_path: path,
        durations_ms: { ...durations, total_ms: Math.round((performance.now() - startedAt) * 100) / 100 },
        outcome: OUTCOMES.has(outcome) ? outcome : 'error',
        ...(pythonDurations ? { python_durations_ms: pythonDurations } : {}),
        ...(FAILURES.has(failureCategory) ? { failure_category: failureCategory } : {}),
        ...(Number.isInteger(upstreamStatus) && upstreamStatus >= 100 && upstreamStatus <= 599
          ? { upstream_http_status: upstreamStatus } : {}),
      });
    },
  };
}

module.exports = { createMongoTiming, readMongoTimingHeader };
