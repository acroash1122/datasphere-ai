/**
 * Fake AI-service responses (API_CONTRACT.md §4) for tests that mock
 * services/aiPipeline.service — the real model is never loaded in tests.
 *
 *   approvedResponse(sql)           → APPROVED with INTENT, PLAN, GENERATED, VALIDATED stages
 *   correctedResponse(badSql, sql)  → FIXABLE attempt 1, CORRECTED, APPROVED attempt 2
 *   blockedResponse(sql, errors)    → BLOCKED with VALIDATED(BLOCKED) + BLOCKED stages
 *   clarifyResponse(message)        → CLARIFY after INTENT
 *   failedResponse()                → FAILED after 3 FIXABLE attempts
 *
 * Plus seedApprovedTrace(): writes QUESTION + VALIDATED(APPROVED) audit rows
 * directly, for tests that need a re-runnable trace without going through /api/ask.
 */
const audit = require('../../src/services/audit.service');

const INTENT = { intent: 'AGGREGATE', confidence: 0.92, target_table: 'orders', operations: ['SUM'],
  group_by: ['region'], links: {}, ambiguous: {} };
const PLAN = { tables: ['orders', 'customers'], joins: ['orders.customer_id = customers.id'],
  plan_steps: ['join orders → customers', 'group by region'] };

function base(status, sql, extra = {}) {
  return {
    status, trace_id: null, intent: INTENT, plan: PLAN, sql_query: sql,
    reasoning_trace: ['linked "revenue" → orders.total', 'validator APPROVED'],
    clarify_message: null, error: null, external_calls: 0, timings: { total_ms: 42 },
    ...extra,
  };
}

const intentStage = () => ({ stage: 'INTENT', latency_ms: 3, payload: { ...INTENT } });
const planStage   = () => ({ stage: 'PLAN', latency_ms: 2, payload: { ...PLAN } });

function approvedResponse(sql) {
  const validation = { status: 'APPROVED', errors: [], trace: ['read-only check passed', 'tables exist'], sql };
  return base('APPROVED', sql, {
    validation,
    attempts: [{ attempt: 1, sql, status: 'APPROVED', errors: [], latency_ms: 900 }],
    stages: [
      intentStage(), planStage(),
      { stage: 'GENERATED', latency_ms: 900, payload: { attempt: 1, sql, source: 'local' } },
      { stage: 'VALIDATED', latency_ms: 4, payload: { status: 'APPROVED', sql, errors: [],
        trace: validation.trace, attempt: 1 } },
    ],
  });
}

function correctedResponse(badSql, sql) {
  const errors = ['unknown column: orders.revenue'];
  return base('APPROVED', sql, {
    validation: { status: 'APPROVED', errors: [], trace: ['read-only check passed'], sql },
    attempts: [
      { attempt: 1, sql: badSql, status: 'FIXABLE', errors, latency_ms: 800 },
      { attempt: 2, sql, status: 'APPROVED', errors: [], latency_ms: 700 },
    ],
    stages: [
      intentStage(), planStage(),
      { stage: 'GENERATED', latency_ms: 800, payload: { attempt: 1, sql: badSql, source: 'local' } },
      { stage: 'VALIDATED', latency_ms: 3, payload: { status: 'FIXABLE', sql: badSql, errors, trace: [], attempt: 1 } },
      { stage: 'CORRECTED', latency_ms: 700, payload: { attempt: 2, previous_sql: badSql, errors, sql } },
      { stage: 'VALIDATED', latency_ms: 3, payload: { status: 'APPROVED', sql, errors: [], trace: [], attempt: 2 } },
    ],
  });
}

function blockedResponse(sql, errors = ['DELETE is not allowed (read-only)']) {
  return base('BLOCKED', sql, {
    validation: { status: 'BLOCKED', errors, trace: ['read-only check FAILED'], sql: null },
    attempts: [{ attempt: 1, sql, status: 'BLOCKED', errors, latency_ms: 500 }],
    error: errors.join('; '),
    stages: [
      intentStage(), planStage(),
      { stage: 'GENERATED', latency_ms: 500, payload: { attempt: 1, sql, source: 'local' } },
      { stage: 'VALIDATED', latency_ms: 2, payload: { status: 'BLOCKED', sql: null, errors, trace: [], attempt: 1 } },
      { stage: 'BLOCKED', latency_ms: 0, payload: { attempt: 1, sql, errors } },
    ],
  });
}

function clarifyResponse(message = 'Which product attribute do you mean: name or category?') {
  return base('CLARIFY', null, {
    plan: null, validation: null, attempts: [], clarify_message: message,
    stages: [{ stage: 'INTENT', latency_ms: 3, payload: { ...INTENT, confidence: 0.4 } }],
  });
}

function failedResponse() {
  const errors = ['unknown column: orders.revenue'];
  const attempts = [1, 2, 3].map(n => ({ attempt: n, sql: 'SELECT revenue FROM orders', status: 'FIXABLE', errors }));
  return base('FAILED', 'SELECT revenue FROM orders', {
    validation: { status: 'FIXABLE', errors, trace: [] }, attempts,
    error: `Could not produce valid SQL after 3 attempts: ${errors[0]}`,
    stages: [intentStage(), planStage()],
  });
}

async function seedApprovedTrace({ workspaceId, userId, connectionId, sql, question = 'seeded question' }) {
  const traceId = audit.newTraceId();
  const common  = { traceId, workspaceId, userId, connectionId };
  await audit.record({ ...common, eventType: 'QUESTION', payload: { question } });
  await audit.record({ ...common, eventType: 'VALIDATED',
    payload: { status: 'APPROVED', sql, errors: [], trace: [], attempt: 1 } });
  return traceId;
}

module.exports = {
  approvedResponse, correctedResponse, blockedResponse, clarifyResponse, failedResponse, seedApprovedTrace,
};
