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
function parseMonthlyMongoCount(question) {
  const match = /^count\s+(\w+)\s+with\s+(?:a\s+)?(\w+)\s+greater\s+than\s+(\d+(?:\.\d+)?)\s+and\s+(?:an?\s+)?(\w+)\s+in\s+([a-z]+)\s+(\d{4})[.!?]?$/i
    .exec(question.trim());
  if (!match) return null;

  const [, collection, amountField, amount, dateField, monthName, year] = match;
  const months = ['january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'];
  const month = months.indexOf(monthName.toLowerCase());
  if (month === -1 || Number(year) < 1000 || Number(year) > 9998) return null;

  const boundary = offset => new Date(Date.UTC(Number(year), month + offset, 1))
    .toISOString().slice(0, 10);

  return {
    collection,
    operation: 'count',
    measure_field: null,
    group_by: null,
    filters: [
      { field: amountField, operator: 'gt', value: Number(amount) },
      { field: dateField, operator: 'gte', value: boundary(0) },
      { field: dateField, operator: 'lt', value: boundary(1) },
    ],
  };
}

function parseGroupedMonthlyMongoCount(question) {
  const match = /^count\s+(?:(completed|pending|shipped|cancelled)\s+)?([a-z_]\w*)\s+(?:in\s+each|by)\s+([a-z_]\w*)\s+where\s+([a-z_]\w*)\s+(?:is\s+)?greater\s+than\s+(\d+(?:\.\d+)?)\s+and\s+([a-z_]\w*)\s+(?:is\s+)?in\s+([a-z]+)\s+(\d{4})[.?!]?$/i.exec(question.trim());
  if (!match) return null;

  const [, status, collection, group, amountField, amount, dateField, monthName, year] = match;
  const months = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ];
  const month = months.indexOf(monthName.toLowerCase());
  const threshold = Number(amount);
  if (month < 0 || Number(year) < 100 || !Number.isFinite(threshold)) return null;

  const boundary = offset => new Date(Date.UTC(Number(year), month + offset, 1))
    .toISOString().slice(0, 10);

  return {
    collection,
    operation: 'count',
    measure_field: null,
    group_by: group,
    filters: [
      { field: amountField, operator: 'gt', value: threshold },
      { field: dateField, operator: 'gte', value: boundary(0) },
      { field: dateField, operator: 'lt', value: boundary(1) },
      ...(status ? [{ field: 'status', operator: 'eq', value: status.toLowerCase() }] : []),
    ],
  };
}

function parseMonthlyRegionSalesRanking(question) {
  const match = /^(?:show\s+)?(?:the\s+)?(top|bottom)\s+(\d+)\s+regions\s+by\s+total\s+sales\s+from\s+(completed|pending|shipped|cancelled)\s+orders\s+in\s+([a-z]+)\s+(\d{4})(?:,\s*(highest|lowest)\s+sales\s+first)?[.!?]?$/i
    .exec(question.trim());
  if (!match) return null;

  const [, rank, size, status, monthName, year, explicitOrder] = match;
  const limit = Number(size);
  const highestFirst = rank.toLowerCase() === 'top';
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  if (explicitOrder && explicitOrder.toLowerCase() !== (highestFirst ? 'highest' : 'lowest')) {
    return null;
  }

  const months = ['january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'];
  const month = months.indexOf(monthName.toLowerCase());
  if (month < 0 || Number(year) < 1000 || Number(year) > 9998) return null;
  const boundary = offset => new Date(Date.UTC(Number(year), month + offset, 1))
    .toISOString().slice(0, 10);

  return {
    collection: 'orders',
    operation: 'sum',
    measure_field: 'total',
    group_by: 'region',
    sort: highestFirst ? 'desc' : 'asc',
    limit,
    filters: [
      { field: 'status', operator: 'eq', value: status.toLowerCase() },
      { field: 'order_date', operator: 'gte', value: boundary(0) },
      { field: 'order_date', operator: 'lt', value: boundary(1) },
    ],
  };
}

exports.ask = async (req, res) => {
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
      const match = /^how many\s+(.+?)\s+are\s+(there|completed|pending|shipped|cancelled)\??$/i.exec(question.trim());
      const requestedStatus = match?.[2].toLowerCase();
      const statusFilter = requestedStatus === 'there' ? undefined : requestedStatus;
      const salesByRegion = /^(?:show\s+)?total\s+sales\s+by\s+region[.?!]?$/i.test(question.trim());
      const collectionName = salesByRegion ? 'orders' : match?.[1].trim();
      let collection = cache.schema_json?.collections?.find(({ name }) => name === collectionName);
      let plan;
      let compiled;
      const collections = cache.schema_json?.collections ?? [];

      if (!collection && !salesByRegion && collections.length) {
        try {
          plan = parseMonthlyRegionSalesRanking(question)
            ?? parseGroupedMonthlyMongoCount(question)
            ?? parseMonthlyMongoCount(question)
            ?? await aiPipeline.planMongoQuery(question, collections, traceId);
        } catch {
          return reply(503, {
            status: 'ERROR', trace_id: traceId, question,
            message: 'The MongoDB planner is unavailable. Check the AI service and try again.',
          });
        }

        if (plan) {
          try {
            compiled = compileMongoPlan(plan, cache.schema_json);
            collection = collections.find(({ name }) => name === compiled.collection);
          } catch (err) {
            logger.warn('MongoDB plan rejected', { trace_id: traceId, reason: err.message });
            return reply(200, {
              status: 'CLARIFY', trace_id: traceId, question,
              message: 'Specify the collection, the field to group by, and any filters.',
            });
          }
        }
      }
      if (salesByRegion && (!collection || !['region', 'status', 'total'].every(
        name => collection.fields?.some(field => field.name === name),
      ))) {
        return reply(200, {
          status: 'CLARIFY', trace_id: traceId, question,
          message: 'Sales by region requires region, status, and total fields in orders. Refresh the connection schema.',
        });
      }

      if (!collection) {
        return reply(200, {
          status: 'CLARIFY', trace_id: traceId, question,
          message: 'Could not build a MongoDB query from this question. Specify the collection, filters, and any grouping field.',
        });
      }

      const current = await DatabaseConnection.findOne({
        where: { id: conn.id, workspace_id: req.user.workspaceId, deleted_at: null },
      });
      if (!current || !sameSettings(conn, current)) {
        return reply(409, {
          status: 'ERROR', trace_id: traceId, question,
          message: MESSAGES.CONNECTION_CHANGED,
        });
      }

      return reply(200, await executeMongo({
        current, plan, compiled, collection, statusFilter, salesByRegion, base, question,
      }));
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

async function executeMongo({ current, plan, compiled, collection, statusFilter, salesByRegion, base, question }) {
  const { traceId } = base;
  const started = Date.now();
  const operation = compiled ? plan.operation : salesByRegion ? 'sumSalesByRegion' : 'countDocuments';
  let rows;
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
    const message = 'Could not run the MongoDB query. Check the connection and refresh its schema.';
    await audit.record({
      ...base, eventType: 'EXEC_FAILED', severity: 'ERROR',
      payload: { message, operation, collection: collection.name },
    });
    return { status: 'EXEC_FAILED', trace_id: traceId, question, message };
  }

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
