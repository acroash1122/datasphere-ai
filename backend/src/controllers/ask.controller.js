const { validationResult } = require('express-validator');
const logger               = require('../config/logger');
const { SchemaCache, DatabaseConnection, AuditEvent } = require('../models');
const aiPipeline           = require('../services/aiPipeline.service');
const audit                = require('../services/audit.service');
const { executeReadOnly }  = require('../services/executor.service');
const { mapExecError, auditDetail } = require('../utils/execErrors');
const { isUuid }           = require('../utils/uuid');

// Ask + rerun (plan Phase 4 / 5, API_CONTRACT.md §3).
//
// THE TRUST RULE: the server never executes SQL sent by the browser.
//  - POST /api/ask takes only { question, connection_id }. SQL is executed only
//    when the AI service's validator APPROVED it, and the text executed is the
//    sql of the APPROVED VALIDATED audit event Node just wrote.
//  - POST /api/queries/:traceId/rerun ignores the body and reads the approved
//    SQL from that trace's VALIDATED event, scoped to the caller's workspace.
// Node is the only writer of audit events; every stage of one question shares
// one trace_id.

const STAGE_EVENTS = new Set(['INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'BLOCKED', 'CLARIFY']);
const AI_STATUSES  = new Set(['APPROVED', 'CLARIFY', 'BLOCKED', 'FAILED', 'ERROR']);

const toArray = (v) => (Array.isArray(v) ? v : []);

// VALIDATED payloads always have exactly this shape (contract §2)
function validatedPayload(p = {}, fallbackSql = null) {
  return {
    status:  p.status || null,
    sql:     p.sql || fallbackSql || null,
    errors:  toArray(p.errors),
    trace:   toArray(p.trace),
    attempt: Number.isInteger(p.attempt) ? p.attempt : null,
  };
}

/**
 * The AI service's per-stage trace (contract §4 `stages`). An older / partial
 * response without stages is rebuilt from intent, plan and attempts so the
 * audit chain is never empty.
 */
function stagesOf(ai) {
  const given = toArray(ai.stages).filter(s => s && STAGE_EVENTS.has(s.stage));
  if (given.length) return given.map(s => ({ ...s, payload: s.payload || {} }));

  const out = [];
  if (ai.intent) out.push({ stage: 'INTENT', payload: ai.intent });
  if (ai.plan)   out.push({ stage: 'PLAN',   payload: ai.plan });
  toArray(ai.attempts).forEach((a, i) => {
    const attempt = a.attempt || i + 1;
    out.push({ stage: i === 0 ? 'GENERATED' : 'CORRECTED', latency_ms: a.latency_ms,
               payload: { attempt, sql: a.sql } });
    out.push({ stage: 'VALIDATED', payload: {
      status: a.status, sql: a.status === 'APPROVED' ? (ai.sql_query || a.sql) : a.sql,
      errors: a.errors, trace: [], attempt } });
  });
  return out;
}

const publicAttempts = (ai) => toArray(ai.attempts).map(a => ({
  attempt: a.attempt, sql: a.sql ?? null, status: a.status ?? null, errors: toArray(a.errors),
}));

const publicValidation = (v) => (v && typeof v === 'object'
  ? { status: v.status ?? null, errors: toArray(v.errors), trace: toArray(v.trace) }
  : null);

function executedMessage(result) {
  return `Returned ${result.rowCount} row(s)${result.truncated ? ' (truncated at 1,000)' : ''} ` +
    `in ${result.durationMs} ms.`;
}

/**
 * Executes approved SQL and writes EXECUTED / EXEC_FAILED under `traceId`.
 * Resolves { ok, result } or { ok: false, failure } (never throws).
 */
async function executeAndAudit({ req, conn, sql, traceId, extraPayload = {} }) {
  const base = { traceId, workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id };
  try {
    const result = await executeReadOnly(conn, sql);
    await audit.record({
      ...base, eventType: 'EXECUTED', latencyMs: result.durationMs,
      payload: { ...extraPayload, row_count: result.rowCount, truncated: result.truncated,
                 duration_ms: result.durationMs },   // never rows
    });
    return { ok: true, result };
  } catch (err) {
    const failure = mapExecError(err);
    await audit.record({
      ...base, eventType: 'EXEC_FAILED', severity: failure.severity,
      payload: { ...extraPayload, sqlstate: failure.sqlstate, message: failure.message,
                 detail: auditDetail(err), sql },
    });
    if (failure.severity === 'ERROR') {
      logger.warn('Execution failed', { traceId, connectionId: conn.id, code: err.code, error: err.message });
    }
    return { ok: false, failure };
  }
}

// ── POST /api/ask ─────────────────────────────────────────────────────────────
// { question, connection_id } → pipeline → (if APPROVED) read-only execution.
// The connection was checked against the caller's workspace by
// loadConnectionFrom(req => req.body.connection_id) → req.dbConnection.
exports.ask = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const conn     = req.dbConnection;
    const question = req.body.question;
    const traceId  = audit.newTraceId();
    const base     = { traceId, workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id };

    // 1. Cached schema = the AI's only view of the database
    const cache = await SchemaCache.findOne({ where: { connection_id: conn.id } });
    if (!cache) {
      return res.status(400).json({ error: 'Schema not extracted yet. Refresh the connection schema.' });
    }

    await audit.record({ ...base, eventType: 'QUESTION', payload: { question } });

    // 2. AI pipeline (90 s timeout, x-service-key + X-Trace-Id). A network
    //    failure / timeout / non-2xx answer is a 502: nothing was decided.
    let ai;
    const started = Date.now();
    try {
      ai = await aiPipeline.callAIPipeline(question, cache.schema_json, conn.id, { traceId });
    } catch (err) {
      await audit.record({
        ...base, eventType: 'PIPELINE_FAILED', severity: 'ERROR', latencyMs: Date.now() - started,
        payload: { status: 'ERROR', error: 'AI pipeline unavailable',
                   detail: err.code || (err.response && `HTTP ${err.response.status}`) || err.message },
      });
      return res.status(502).json({
        error: 'AI pipeline unavailable. Try again shortly.', trace_id: traceId, status: 'ERROR',
      });
    }
    ai = ai && typeof ai === 'object' ? ai : {};
    const aiStatus = AI_STATUSES.has(ai.status) ? ai.status : 'ERROR';

    // 3. One audit event per pipeline stage, in order
    let approved = null;        // payload of the APPROVED VALIDATED event as stored
    let blockedWritten = false;
    for (const s of stagesOf(ai)) {
      const payload = s.stage === 'VALIDATED' ? validatedPayload(s.payload) : s.payload;
      const saved = await audit.record({ ...base, eventType: s.stage, payload, latencyMs: s.latency_ms });
      if (s.stage === 'BLOCKED') blockedWritten = true;
      if (s.stage === 'VALIDATED' && payload.status === 'APPROVED' && saved) approved = saved.payload;
    }

    // Invariants the stage list may not cover
    if (aiStatus === 'APPROVED' && !approved) {
      const saved = await audit.record({ ...base, eventType: 'VALIDATED', payload: validatedPayload({
        ...publicValidation(ai.validation), status: 'APPROVED',
        attempt: toArray(ai.attempts).length || 1,
      }, ai.sql_query) });
      approved = saved ? saved.payload : null;
    }
    if (aiStatus === 'BLOCKED' && !blockedWritten) {
      await audit.record({ ...base, eventType: 'BLOCKED', payload: {
        sql: ai.sql_query || null, errors: toArray(ai.validation?.errors) } });
    }
    if (aiStatus === 'CLARIFY') {
      await audit.record({ ...base, eventType: 'CLARIFY', payload: { clarify_message: ai.clarify_message || null } });
    }
    if (aiStatus === 'FAILED' || aiStatus === 'ERROR') {
      await audit.record({
        ...base, eventType: 'PIPELINE_FAILED', severity: aiStatus === 'FAILED' ? 'WARN' : 'ERROR',
        latencyMs: ai.timings?.total_ms,
        payload: { status: aiStatus, error: ai.error || null, attempts: toArray(ai.attempts).length },
      });
    }

    const response = {
      trace_id:        traceId,
      status:          aiStatus,
      question,
      intent:          ai.intent ?? null,
      plan:            ai.plan ?? null,
      sql:             ai.sql_query ?? null,
      validation:      publicValidation(ai.validation),
      attempts:        publicAttempts(ai),
      reasoning_trace: toArray(ai.reasoning_trace),
      clarify_message: ai.clarify_message ?? null,
      message:         null,
    };

    switch (aiStatus) {
      case 'CLARIFY':
        response.message = ai.clarify_message || 'Please rephrase your question.';
        return res.status(200).json(response);
      case 'BLOCKED': {
        const why = toArray(ai.validation?.errors).join('; ') || ai.error;
        response.message = why ? `Blocked for safety: ${why}` : 'Blocked for safety';
        return res.status(200).json(response);
      }
      case 'FAILED':
        response.message = ai.error || 'Could not produce valid SQL for this question.';
        return res.status(200).json(response);
      case 'ERROR':
        response.message = 'The AI pipeline could not process this question. Try again or rephrase it.';
        return res.status(200).json(response);
      default: break;     // APPROVED → execute
    }

    // 4. APPROVED: execute exactly the SQL recorded in the VALIDATED event.
    //    No audit record → no execution (every execution must be traceable).
    if (!approved || !approved.sql) {
      response.status  = 'ERROR';
      response.message = 'Could not record the audit trail for this query, so it was not executed.';
      return res.status(200).json(response);
    }
    response.sql = approved.sql;

    const run = await executeAndAudit({ req, conn, sql: approved.sql, traceId });
    if (run.ok) {
      response.status  = 'EXECUTED';
      response.message = executedMessage(run.result);
      response.result  = run.result;
    } else {
      response.status  = 'EXEC_FAILED';
      response.message = run.failure.message;
      if (run.failure.suggest_refresh) response.suggest_refresh = true;
    }
    return res.status(200).json(response);
  } catch (err) {
    logger.error('Ask error', { error: err.message, stack: err.stack });
    return res.status(500).json({ error: 'Internal server error processing question.' });
  }
};

// Latest APPROVED VALIDATED event of a trace, inside one workspace (or null)
async function findApproved(traceId, workspaceId) {
  if (!isUuid(traceId)) return null;
  return AuditEvent.findOne({
    where: {
      trace_id:     traceId,
      workspace_id: workspaceId,
      event_type:   'VALIDATED',
      payload:      { status: 'APPROVED' },
    },
    order: [['id', 'DESC']],
  });
}

// The question of a trace (from its QUESTION event), or null
async function findQuestion(traceId, workspaceId) {
  const q = await AuditEvent.findOne({
    where: { trace_id: traceId, workspace_id: workspaceId, event_type: 'QUESTION' },
    order: [['id', 'ASC']],
  });
  return q ? q.payload?.question ?? null : null;
}

// ── POST /api/queries/:traceId/rerun ─────────────────────────────────────────
// Re-executes a stored APPROVED query (Saved Insights, dashboards later).
// The request body is IGNORED — the SQL comes only from the audit trail.
exports.rerun = async (req, res) => {
  try {
    const sourceTraceId = req.params.traceId;
    const workspaceId   = req.user.workspaceId;

    const validated = await findApproved(sourceTraceId, workspaceId);
    if (!validated || !validated.payload?.sql) {
      return res.status(404).json({ error: 'No approved query found for this trace.' });
    }

    // The connection of the trace must still exist in this workspace
    const conn = validated.connection_id && await DatabaseConnection.findOne({
      where: { id: validated.connection_id, workspace_id: workspaceId },
    });
    if (!conn) return res.status(404).json({ error: 'Connection not found' });

    const sql      = validated.payload.sql;
    const traceId  = audit.newTraceId();
    const question = await findQuestion(sourceTraceId, workspaceId);

    await audit.record({
      traceId, workspaceId, userId: req.user.id, connectionId: conn.id,
      eventType: 'RERUN', payload: { source_trace_id: sourceTraceId, question, sql },
    });

    const run = await executeAndAudit({
      req, conn, sql, traceId, extraPayload: { source_trace_id: sourceTraceId },
    });

    const response = {
      trace_id:        traceId,
      source_trace_id: sourceTraceId,
      connection_id:   conn.id,
      question,
      sql,
    };
    if (run.ok) {
      return res.status(200).json({ ...response, status: 'EXECUTED',
        message: executedMessage(run.result), result: run.result });
    }
    return res.status(200).json({
      ...response, status: 'EXEC_FAILED', message: run.failure.message,
      ...(run.failure.suggest_refresh ? { suggest_refresh: true } : {}),
    });
  } catch (err) {
    logger.error('Rerun error', { error: err.message, stack: err.stack });
    return res.status(500).json({ error: 'Internal server error re-running query.' });
  }
};

exports.findApproved = findApproved;
exports.findQuestion = findQuestion;
