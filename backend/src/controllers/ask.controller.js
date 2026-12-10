const { validationResult } = require('express-validator');
const logger               = require('../config/logger');
const { SchemaCache, DatabaseConnection, AuditEvent, SavedInsight } = require('../models');
const aiPipeline           = require('../services/aiPipeline.service');
const audit                = require('../services/audit.service');
const { executeReadOnly }  = require('../services/executor.service');
const { isSystemSchema, SYSTEM_DB_MESSAGE } = require('../services/connectionTester');
const { hasPermission }    = require('../config/permissions');
const { mapExecError, auditDetail } = require('../utils/execErrors');
const { isUuid }           = require('../utils/uuid');
const historyService      = require('../services/conversation.service');
const { decrypt } = require('../services/encryption.service');
const { countMongoDocuments, sumMongoSalesByRegion, runMongoAggregation } = require('../services/mongoConnection');
const { compileMongoPlan } = require('../services/mongoPlan');
const { performance } = require('node:perf_hooks');
const { createMongoTiming } = require('../services/mongoTiming');
const { planMongoRules, matchDirectMongoRule, reviewMongoPlan } = require('../services/mongoRulesPlanner');
const { mongoPlannerFailure } = require('../services/mongoPlannerFailure');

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
//
// Before anything runs:
//  - a connection whose cached schema is DataSphere's own system database is
//    refused (400) — its tables hold password hashes and the audit trail;
//  - the connection row is re-read right before executing: an edit or delete
//    while the AI was thinking fails the question cleanly instead of running
//    it on settings that no longer exist (poolRegistry.js keys pools by them);
//  - the approved SQL must survive the audit write unchanged and be at most
//    MAX_EXEC_SQL_LENGTH characters, else it is not executed (status ERROR).

const STAGE_EVENTS = new Set(['INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'BLOCKED', 'CLARIFY']);
const AI_STATUSES  = new Set(['APPROVED', 'CLARIFY', 'BLOCKED', 'FAILED', 'ERROR']);

const MAX_EXEC_SQL_LENGTH = 20000;
const MESSAGES = Object.freeze({
  CONNECTION_CHANGED: 'This connection was changed or removed while the question was running.',
  SQL_MISMATCH:       'The approved SQL could not be recorded unchanged in the audit trail, so it was not executed.',
  SQL_TOO_LONG:       'The approved SQL is longer than 20,000 characters, so it was not executed.',
  NOT_FOUND:          'No approved query found for this trace.',
});

const toArray = (v) => (Array.isArray(v) ? v : []);

// The settings a query runs against (name / status changes don't matter)
const CONNECT_SETTINGS = ['db_type', 'host', 'port', 'database_name', 'db_username', 'ssl', 'encrypted_password'];
const sameSettings = (a, b) => CONNECT_SETTINGS.every(k => String(a[k]) === String(b[k]));

// Is the cached schema of a connection DataSphere's own system DB? (catches
// rows created before the create / edit check existed)
async function isSystemConnection(connectionId, cache) {
  const c = cache || await SchemaCache.findOne({ where: { connection_id: connectionId }, attributes: ['schema_json'] });
  return Boolean(c && isSystemSchema(c.schema_json));
}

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
 * Re-reads the connection row first (workspace-scoped, soft-deleted rows
 * excluded) and executes with THAT row; gone or re-pointed → a clean failure.
 * Resolves { ok, result } or { ok: false, failure } (never throws).
 */
async function executeAndAudit({ req, conn, sql, traceId, extraPayload = {} }) {
  const base = { traceId, workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id };

  const current = await DatabaseConnection.findOne({ where: { id: conn.id, workspace_id: req.user.workspaceId } });
  if (!current || !sameSettings(conn, current)) {
    const failure = { sqlstate: null, message: MESSAGES.CONNECTION_CHANGED, severity: 'WARN', suggest_refresh: false };
    await audit.record({
      ...base, eventType: 'EXEC_FAILED', severity: failure.severity,
      payload: { ...extraPayload, message: failure.message,
                 reason: current ? 'connection_changed' : 'connection_removed', sql },
    });
    return { ok: false, failure };
  }

  try {
    const result = await executeReadOnly(current, sql);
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

/**
 * Refuses to execute: logs, writes EXEC_FAILED (ERROR) on the trace and
 * resolves the user-facing message. Used when the stored SQL is not exactly
 * what was approved, or is too long.
 */
async function refuseExecution({ req, conn, traceId, sql, reason, message, extraPayload = {} }) {
  logger.error('Approved SQL not executed', { traceId, connectionId: conn.id, reason });
  await audit.record({
    traceId, workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id,
    eventType: 'EXEC_FAILED', severity: 'ERROR',
    payload: { ...extraPayload, message, reason, sql_length: typeof sql === 'string' ? sql.length : null },
  });
  return message;
}

// ── POST /api/ask ─────────────────────────────────────────────────────────────
// { question, connection_id } → pipeline → (if APPROVED) read-only execution.
// The connection was checked against the caller's workspace by
// loadConnectionFrom(req => req.body.connection_id) → req.dbConnection.
exports.ask = async (req, res) => {
  const requestStartedAt = performance.now();
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  let history = null;
  let schemaHash = null;
  const reply = async (code, body) => {
    try {
      const saved = await historyService.complete(history, body, code, schemaHash);
      return res.status(code).json(saved);
    } catch (err) {
      logger.error('Could not persist conversation answer', { error: err.message });
      return res.status(503).json({ ...body, history_saved: false,
        conversation_id: history?.conversation.id, turn_id: history?.turn.id,
        error: 'The answer could not be saved. Reopen the conversation before submitting again.' });
    }
  };
  try {
    const conn     = req.dbConnection;
    const question = req.body.question;
    history = await historyService.begin(req);
    if (history?.replay) {
      return res.status(history.turn.http_status || (history.turn.state === 'PENDING' ? 202 : 200))
        .json(historyService.replay(history));
    }
    const traceId  = history?.turn.trace_id || audit.newTraceId();
    const base     = { traceId, workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id };

    if (conn.db_type !== 'postgresql' && conn.db_type !== 'mongodb') {
      return reply(422, { status: 'ERROR', trace_id: traceId, question,
        message: 'Query execution for this database type is not available yet.' });
    }

    // 1. Cached schema = the AI's only view of the database
    const cache = await SchemaCache.findOne({ where: { connection_id: conn.id } });
    if (!cache) {
      return reply(400, { error: 'Schema not extracted yet. Refresh the connection schema.' });
    }
    schemaHash = cache.schema_hash;
    // Never send DataSphere's own system schema to the AI, never query it
    if (conn.db_type === 'postgresql' && await isSystemConnection(conn.id, cache)) {
      return reply(400, { error: SYSTEM_DB_MESSAGE });
    }

    const questionEvent = await audit.record({ ...base, eventType: 'QUESTION', payload: { question,
      ...(history ? { conversation_id: history.conversation.id, conversation_owner_id: req.user.id } : {}),
    } });
    if (!questionEvent) {
      const error = 'Could not record the audit trail for this question, so it was not processed.';
      return reply(503, { error, message: error, trace_id: traceId, status: 'ERROR' });
    }

    if (conn.db_type === 'mongodb') {
      const timing = createMongoTiming(traceId, requestStartedAt);
      const stopPlanning = timing.start('planning_ms');
      let outcome = 'error';
      let failureCategory = 'internal_error';
      let upstreamStatus;
      try {
        const schema = cache.schema_json;
        const collections = schema?.collections ?? [];
        const direct = matchDirectMongoRule(question, schema);
        const salesByRegion = direct?.salesByRegion ?? false;
        const statusFilter = direct?.statusFilter;
        let collection = direct?.collection;
        let plan;
        let compiled;
        let extractedConstraints;

        if (!direct) {
          timing.path('structured_rule');
          const decision = planMongoRules(question, schema);
          if (['clarify', 'unsupported'].includes(decision.kind)) {
            stopPlanning();
            outcome = decision.kind === 'unsupported' ? 'unsupported' : 'clarify';
            failureCategory = decision.kind === 'unsupported' ? 'unsupported_operation' : 'ambiguous';
            return await reply(200, { status: 'CLARIFY', trace_id: traceId, question, message: decision.message });
          }
          if (decision.kind === 'planned') plan = decision.plan;
          else if (collections.length) {
            extractedConstraints = decision.constraints;
            timing.path('qwen');
            const stopUpstream = timing.start('upstream_request_ms');
            try {
              plan = await aiPipeline.planMongoQuery(question, collections, traceId, {
                onTiming: timing.python, collectionName: extractedConstraints?.collection,
              });
              upstreamStatus = 200;
            } catch (err) {
              stopUpstream();
              const failure = mongoPlannerFailure(err);
              outcome = 'planner_failed';
              failureCategory = failure.category;
              upstreamStatus = failure.upstreamStatus;
              stopPlanning();
              return await reply(failure.httpStatus, {
                status: 'ERROR', trace_id: traceId, question, message: failure.message,
              });
            } finally { stopUpstream(); }
          }
        }
        stopPlanning();

        if (!direct && !plan) {
          outcome = 'clarify';
          failureCategory = 'no_plan';
          return await reply(200, {
            status: 'CLARIFY', trace_id: traceId, question,
            message: 'Could not build a MongoDB query from this question. Specify the collection, filters, and any grouping field.',
          });
        }

        const stopCompile = timing.start('validation_compile_ms');
        try {
          if (!direct && extractedConstraints) {
            const review = reviewMongoPlan(plan, extractedConstraints);
            if (!review.ok) {
              stopCompile();
              outcome = 'constraint_rejected';
              failureCategory = 'constraint_mismatch';
              await audit.record({ ...base, eventType: 'CLARIFY', payload: { reason: 'constraint_mismatch' } });
              return await reply(200, { status: 'CLARIFY', trace_id: traceId, question, message: review.message });
            }
          }
          // Validate identifiers/types on legacy shortcuts too. Their existing
          // executors and audit formats stay intact. For the sales shortcut,
          // the executor still includes BOTH completed and shipped orders;
          // the template checks the status field's type, not that fixed set.
          const validationPlan = plan ?? (salesByRegion ? {
            collection: 'orders', operation: 'sum', measure_field: 'total', group_by: 'region',
            filters: [{ field: 'status', operator: 'eq', value: 'completed' }],
          } : {
            collection: collection.name, operation: 'count', measure_field: null, group_by: null,
            filters: statusFilter ? [{ field: 'status', operator: 'eq', value: statusFilter }] : [],
          });
          const validated = compileMongoPlan(validationPlan, schema);
          if (!direct) {
            compiled = validated;
            collection = collections.find(item => item.name === compiled.collection);
          }
        } catch {
          stopCompile();
          outcome = 'compilation_rejected';
          failureCategory = 'invalid_plan';
          return await reply(200, {
            status: 'CLARIFY', trace_id: traceId, question,
            message: salesByRegion
              ? 'Sales by region requires region, status, and total fields in orders. Refresh the connection schema.'
              : 'Specify the collection, the field to group by, and any filters.',
          });
        } finally { stopCompile(); }

        const current = await DatabaseConnection.findOne({
          where: { id: conn.id, workspace_id: req.user.workspaceId, deleted_at: null },
        });
        if (!current || !sameSettings(conn, current)) {
          outcome = 'connection_changed';
          failureCategory = 'connection_changed';
          return await reply(409, {
            status: 'ERROR', trace_id: traceId, question, message: MESSAGES.CONNECTION_CHANGED,
          });
        }
        const result = await executeMongo({
          current, plan, compiled, collection, statusFilter, salesByRegion, base, question, timing,
        });
        outcome = result.status === 'EXECUTED' ? 'executed' : 'execution_failed';
        failureCategory = result.status === 'EXECUTED' ? undefined : 'execution_error';
        return await reply(200, result);
      } finally {
        stopPlanning();
        timing.finish(outcome, failureCategory, upstreamStatus);
      }
    }

    // 2. AI pipeline (180 s default timeout, x-service-key + X-Trace-Id). A network
    //    failure / timeout / non-2xx answer is a 502: nothing was decided.
    let ai;
    const started = Date.now();
    try {
      const conversationContext = await historyService.interpretationContext(history, req.user, conn.id);
      ai = await aiPipeline.callAIPipeline(question, cache.schema_json, conn.id,
        { traceId, ...(conversationContext.length ? { conversationContext } : {}) });
    } catch (err) {
      const modelCode = err.response?.status === 503 ? err.response?.data?.detail?.code : null;
      const timedOut = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
      const error = modelCode === 'MODEL_LOADING' ? 'The AI model is loading. Please wait before asking again.'
        : modelCode === 'MODEL_ERROR' ? 'The AI model could not load. Check the AI service logs and restart it.'
        : timedOut ? 'AI generation took too long. Try a narrower question and avoid submitting overlapping requests.'
        : 'AI pipeline unavailable. Try again shortly.';
      await audit.record({
        ...base, eventType: 'PIPELINE_FAILED', severity: 'ERROR', latencyMs: Date.now() - started,
        payload: { status: 'ERROR', error,
                   detail: err.code || (err.response && `HTTP ${err.response.status}`) || err.message },
      });
      return reply(modelCode ? 503 : timedOut ? 504 : 502,
        { error, message: error, trace_id: traceId, status: 'ERROR' });
    }
    ai = ai && typeof ai === 'object' ? ai : {};
    const aiStatus = AI_STATUSES.has(ai.status) ? ai.status : 'ERROR';

    // 3. One audit event per pipeline stage, in order
    let approved = null;        // payload of the APPROVED VALIDATED event as stored
    let approvedSql = null;     // ... and the SQL the AI approved, before storage
    let blockedWritten = false;
    for (const s of stagesOf(ai)) {
      const payload = s.stage === 'VALIDATED' ? validatedPayload(s.payload) : s.payload;
      const saved = await audit.record({ ...base, eventType: s.stage, payload, latencyMs: s.latency_ms });
      if (s.stage === 'BLOCKED') blockedWritten = true;
      if (s.stage === 'VALIDATED' && payload.status === 'APPROVED' && saved) {
        approved    = saved.payload;
        approvedSql = payload.sql;
      }
    }

    // Invariants the stage list may not cover
    if (aiStatus === 'APPROVED' && !approved) {
      const payload = validatedPayload({
        ...publicValidation(ai.validation), status: 'APPROVED',
        attempt: toArray(ai.attempts).length || 1,
      }, ai.sql_query);
      const saved = await audit.record({ ...base, eventType: 'VALIDATED', payload });
      approved    = saved ? saved.payload : null;
      approvedSql = payload.sql;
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
      ...(ai.error_code ? { error_code: ai.error_code } : {}),
    };

    switch (aiStatus) {
      case 'CLARIFY':
        response.message = ai.clarify_message || 'Please rephrase your question.';
        return reply(200, response);
      case 'BLOCKED': {
        const why = toArray(ai.validation?.errors).join('; ') || ai.error;
        response.message = why ? `Blocked for safety: ${why}` : 'Blocked for safety';
        return reply(200, response);
      }
      case 'FAILED':
        response.message = ai.error || 'Could not produce valid SQL for this question.';
        return reply(200, response);
      case 'ERROR':
        response.message = ai.error_code === 'AI_GENERATION_TIMEOUT'
          ? 'Local AI generation exceeded its time budget. No query was executed. Check the AI service performance before retrying.'
          : ai.error_code === 'AI_MODEL_BUSY'
            ? 'The local AI model is busy finishing another request. Please wait before retrying.'
          : ai.error_code === 'INTENT_MODEL_UNAVAILABLE'
          ? 'The local intent model is unavailable or timed out. Please try again shortly.'
          : ai.error_code === 'INVALID_INTENT_OUTPUT'
            ? 'The AI could not produce a valid, complete interpretation. No query was executed.'
            : 'The AI pipeline could not process this question. Try again or rephrase it.';
        return reply(200, response);
      default: break;     // APPROVED → execute
    }

    // 4. APPROVED: execute exactly the SQL recorded in the VALIDATED event.
    //    No audit record → no execution (every execution must be traceable).
    if (!approved || !approved.sql) {
      response.status  = 'ERROR';
      response.message = 'Could not record the audit trail for this query, so it was not executed.';
      return reply(200, response);
    }
    response.sql = approved.sql;

    // The stored text is what executes: it must be exactly what the validator
    // approved (audit redaction / truncation must never rewrite it)
    if (approved.sql !== approvedSql || approved.sql.length > MAX_EXEC_SQL_LENGTH) {
      const mismatch = approved.sql !== approvedSql;
      response.status  = 'ERROR';
      response.message = await refuseExecution({
        req, conn, traceId, sql: approved.sql,
        reason:  mismatch ? 'stored_sql_mismatch' : 'sql_too_long',
        message: mismatch ? MESSAGES.SQL_MISMATCH : MESSAGES.SQL_TOO_LONG,
      });
      return reply(200, response);
    }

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
    return reply(200, response);
  } catch (err) {
    logger.error('Ask error', { error: err.message, stack: err.stack });
    return reply(err.status || 500, { status: 'ERROR', error: err.status ? err.message : 'Internal server error processing question.' });
  }
};

async function executeMongo({ current, plan, compiled, collection, statusFilter, salesByRegion, base, question, timing }) {
  const { traceId } = base;
  const started = Date.now();
  const operation = compiled ? plan.operation : salesByRegion ? 'sumSalesByRegion' : 'countDocuments';
  let rows;
  const stopExecution = timing?.start('execution_ms');
  try {
    const config = {
      host: current.host,
      port: current.port,
      database_name: current.database_name,
      db_username: current.db_username,
      password: decrypt(current.encrypted_password),
      ssl: current.ssl,
    };
    if (compiled) {
      const groups = await runMongoAggregation(config, compiled);
      rows = plan.group_by
        ? groups.map(({ _id, value }) => [
            _id == null ? null : plan.time_bucket === 'month' ? _id.toISOString() : String(_id),
            value,
          ])
        : [[groups[0]?.value ?? 0]];
    } else if (salesByRegion) {
      const groups = await sumMongoSalesByRegion(config);
      rows = groups.map(group => [group._id, group.total_sales]);
    } else {
      rows = [[await countMongoDocuments(config, collection.name, statusFilter)]];
    }
  } catch {
    stopExecution?.();
    const message = 'Could not run the MongoDB query. Check the connection and refresh its schema.';
    await audit.record({
      ...base, eventType: 'EXEC_FAILED', severity: 'ERROR',
      payload: { message, operation, collection: collection.name },
    });
    return { status: 'EXEC_FAILED', trace_id: traceId, question, message };
  }

  stopExecution?.();
  const durationMs = Date.now() - started;
  const mongoQuery = compiled
    ? {
        language: 'mongodb',
        operation: 'aggregate',
        collection: compiled.collection,
        pipeline: require('mongodb').BSON.EJSON.serialize(compiled.pipeline),
      }
    : salesByRegion ? null : {
        language: 'mongodb',
        operation: 'countDocuments',
        collection: collection.name,
        filter: statusFilter ? { status: statusFilter } : {},
      };
  const executed = await audit.record({
    ...base, eventType: 'EXECUTED', latencyMs: durationMs,
    payload: {
      operation, collection: collection.name, row_count: Math.min(rows.length, 100),
      ...(compiled
        ? { mongo_plan: plan }
        : { filter: salesByRegion ? { status: { $in: ['completed', 'shipped'] } } : statusFilter ? { status: statusFilter } : {} }),
    },
  });
  return {
    status: 'EXECUTED', trace_id: traceId, question,
    ...(mongoQuery ? { query: mongoQuery } : {}),
    can_pin: Boolean(executed && isReplayableMongoPayload(executed.payload)),
    message: compiled ? 'MongoDB query completed.'
      : salesByRegion ? 'Sales by region for completed and shipped orders.' : 'Count: ' + rows[0][0] + '.',
    result: {
      columns: compiled
        ? [
            ...(plan.group_by ? [{ name: plan.group_by, kind: plan.time_bucket === 'month' ? 'date' : 'string' }] : []),
            { name: plan.operation === 'count' ? 'count' : 'total_' + plan.measure_field, kind: 'number' },
          ]
        : salesByRegion
          ? [{ name: 'region', kind: 'string' }, { name: 'total_sales', kind: 'number' }]
          : [{ name: 'count', kind: 'number' }],
      rows: rows.slice(0, 100),
      rowCount: Math.min(rows.length, 100),
      truncated: rows.length > 100,
      durationMs,
    },
  };
}

// Latest APPROVED VALIDATED event of a trace, inside one workspace.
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

async function findExecutedMongo(traceId, workspaceId) {
  if (!isUuid(traceId)) return null;
  const event = await AuditEvent.findOne({
    where: { trace_id: traceId, workspace_id: workspaceId, event_type: 'EXECUTED' },
    order: [['id', 'DESC']],
  });
  if (!isReplayableMongoPayload(event?.payload)) return null;
  const question = await AuditEvent.findOne({
    where: { trace_id: traceId, workspace_id: workspaceId, connection_id: event.connection_id, event_type: 'QUESTION' },
    attributes: ['id'],
  });
  return question ? event : null;
}

function isReplayableMongoPayload(payload) {
  if (typeof payload?.collection !== 'string') return false;
  if (/\[REDACTED\]|\[truncated\]|\[Depth limit\]|\[Circular\]/.test(JSON.stringify(payload))) return false;
  if (['count', 'sum'].includes(payload.operation)) {
    return payload.mongo_plan?.operation === payload.operation && payload.mongo_plan.collection === payload.collection;
  }
  if (payload.operation === 'sumSalesByRegion') return payload.collection === 'orders';
  if (payload.operation !== 'countDocuments') return false;
  const keys = Object.keys(payload.filter ?? {});
  return !keys.length || (keys.length === 1 && keys[0] === 'status'
    && ['completed', 'pending', 'shipped', 'cancelled'].includes(payload.filter.status));
}

async function rerunMongo(req, res, conn, event) {
  const { operation, mongo_plan: plan, collection: name, filter } = event.payload;
  const sourceTraceId = event.trace_id;
  const workspaceId = req.user.workspaceId;
  const traceId = audit.newTraceId();
  const question = await findQuestion(sourceTraceId, workspaceId);
  const base = { traceId, workspaceId, userId: req.user.id, connectionId: conn.id };
  const response = { trace_id: traceId, source_trace_id: sourceTraceId, connection_id: conn.id, question };
  const cache = await SchemaCache.findOne({ where: { connection_id: conn.id } });
  const collection = cache?.schema_json?.collections?.find(item => item.name === name);
  const salesByRegion = operation === 'sumSalesByRegion';
  const statusFilter = operation === 'countDocuments' ? filter?.status : undefined;
  await audit.record({ ...base, eventType: 'RERUN', payload: { source_trace_id: sourceTraceId, question, operation } });

  let compiled;
  try {
    if (!collection) throw new Error('Collection is missing from the saved schema.');
    const required = salesByRegion ? ['region', 'status', 'total'] : statusFilter ? ['status'] : [];
    if (required.some(field => !collection.fields?.some(item => item.name === field))) {
      throw new Error('A required field is missing from the saved schema.');
    }
    if (plan) compiled = compileMongoPlan(plan, cache.schema_json);
  } catch {
    const message = 'Saved MongoDB query no longer matches the connection schema. Refresh the schema and try again.';
    await audit.record({ ...base, eventType: 'EXEC_FAILED', severity: 'ERROR', payload: { message, operation, collection: name } });
    return res.json({ ...response, status: 'EXEC_FAILED', message, suggest_refresh: true });
  }

  const current = await DatabaseConnection.findOne({
    where: { id: conn.id, workspace_id: workspaceId, deleted_at: null },
  });
  if (!current || !sameSettings(conn, current)) {
    return res.status(409).json({ error: MESSAGES.CONNECTION_CHANGED });
  }
  const result = await executeMongo({
    current, plan, compiled, collection, statusFilter, salesByRegion, base, question,
  });
  return res.json({ ...response, ...result });
}

// The question of a trace (from its QUESTION event), or null
async function findQuestion(traceId, workspaceId) {
  const q = await AuditEvent.findOne({
    where: { trace_id: traceId, workspace_id: workspaceId, event_type: 'QUESTION' },
    order: [['id', 'ASC']],
  });
  return q ? q.payload?.question ?? null : null;
}

// Is the trace pinned as a Saved Insight in this workspace?
async function isPinned(traceId, workspaceId) {
  if (!isUuid(traceId)) return false;
  const pinned = await SavedInsight.findOne({
    where: { trace_id: traceId, workspace_id: workspaceId }, attributes: ['id'],
  });
  return Boolean(pinned);
}

// ── POST /api/queries/:traceId/rerun ─────────────────────────────────────────
// Re-executes a stored APPROVED query (Saved Insights, dashboards later).
// The request body is IGNORED — the SQL comes only from the audit trail.
// Callers with 'query:ask' (Admin / Editor) may re-run any approved trace of
// their workspace (re-run from chat). Everyone else (Viewers, 'insights:view')
// only traces pinned as a Saved Insight in the workspace — otherwise 404, the
// same answer as an unknown trace.
exports.rerun = async (req, res) => {
  try {
    const sourceTraceId = req.params.traceId;
    const workspaceId   = req.user.workspaceId;

    if (!(await historyService.canAccessTrace(sourceTraceId, req.user))) {
      return res.status(404).json({ error: MESSAGES.NOT_FOUND });
    }

    if (!hasPermission(req.user.role, 'query:ask') && !(await isPinned(sourceTraceId, workspaceId))) {
      return res.status(404).json({ error: MESSAGES.NOT_FOUND });
    }

    const validated = await findApproved(sourceTraceId, workspaceId);
    const mongo = validated ? null : await findExecutedMongo(sourceTraceId, workspaceId);
    if (!mongo && !validated?.payload?.sql) {
      return res.status(404).json({ error: MESSAGES.NOT_FOUND });
    }

    // The connection of the trace must still exist in this workspace
    const connectionId = (validated ?? mongo).connection_id;
    const conn = connectionId && await DatabaseConnection.findOne({
      where: { id: connectionId, workspace_id: workspaceId },
    });
    if (!conn) return res.status(404).json({ error: 'Connection not found' });
    if (mongo && conn.db_type === 'mongodb') return await rerunMongo(req, res, conn, mongo);
    if (mongo || conn.db_type !== 'postgresql') return res.status(422).json({ error: 'Query execution for this database type is not available yet.' });
    if (await isSystemConnection(conn.id)) {
      return res.status(400).json({ error: SYSTEM_DB_MESSAGE });
    }

    const sql      = validated.payload.sql;
    const traceId  = audit.newTraceId();
    const question = await findQuestion(sourceTraceId, workspaceId);

    await audit.record({
      traceId, workspaceId, userId: req.user.id, connectionId: conn.id,
      eventType: 'RERUN', payload: { source_trace_id: sourceTraceId, question, sql },
    });

    const response = {
      trace_id:        traceId,
      source_trace_id: sourceTraceId,
      connection_id:   conn.id,
      question,
      sql,
    };

    if (sql.length > MAX_EXEC_SQL_LENGTH) {
      const message = await refuseExecution({
        req, conn, traceId, sql, reason: 'sql_too_long', message: MESSAGES.SQL_TOO_LONG,
        extraPayload: { source_trace_id: sourceTraceId },
      });
      return res.status(200).json({ ...response, status: 'ERROR', message });
    }

    const run = await executeAndAudit({
      req, conn, sql, traceId, extraPayload: { source_trace_id: sourceTraceId },
    });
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
exports.findExecutedMongo = findExecutedMongo;
exports.findQuestion = findQuestion;
exports.MAX_EXEC_SQL_LENGTH = MAX_EXEC_SQL_LENGTH;
exports.MESSAGES = MESSAGES;
