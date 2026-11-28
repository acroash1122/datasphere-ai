const crypto     = require('crypto');
const logger     = require('../config/logger');
const AuditEvent = require('../models/AuditEvent');
const { redactValue } = require('../utils/redact');

/**
 * Audit trail writer (plan Phase 4, API_CONTRACT.md §2). Node is the ONLY
 * writer of audit_events; the AI service only returns its stages.
 *
 *   record({ traceId, workspaceId, userId, connectionId, eventType,
 *            severity?, payload?, latencyMs? })  → the saved row, or null
 *   newTraceId()                                → crypto.randomUUID()
 *   defaultSeverity(eventType)                  → contract default
 *
 * Rules:
 *  - insert-only (the table's triggers reject UPDATE / DELETE / TRUNCATE);
 *  - the payload is redacted before it is stored: secret keys (password,
 *    db_password, encrypted_*, token, uri, connectionString, ...) are DROPPED,
 *    postgres URIs / JWTs / Bearer tokens inside strings are masked, and
 *    result data (rows, result) is never stored;
 *  - EXCEPT the string values of `sql` / `previous_sql`, stored verbatim and
 *    never truncated: they are the business record, and /api/ask + rerun
 *    execute exactly the stored approved SQL (masking "pwd=1" to
 *    "pwd=[REDACTED]" or cutting at 20k chars changed what ran);
 *  - it NEVER throws into the request path: a failed insert is logged and
 *    record() resolves to null.
 */
const EVENT_TYPES = Object.freeze([
  'QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'BLOCKED', 'CLARIFY',
  'PIPELINE_FAILED', 'EXECUTED', 'EXEC_FAILED', 'RERUN',
  'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOCKOUT', 'ROLE_CHANGED',
  'USER_CREATED', 'USER_DELETED', 'USER_STATUS_CHANGED',
  'CONNECTION_CREATED', 'CONNECTION_UPDATED', 'CONNECTION_DELETED', 'SCHEMA_REFRESHED',
  'INSIGHT_SAVED', 'INSIGHT_DELETED', 'WORKSPACE_CREATED',
  'INVITATION_CREATED', 'INVITATION_RESENT', 'INVITATION_REVOKED', 'INVITATION_ACCEPTED',
  'INVITATION_EMAIL_ACCEPTED', 'INVITATION_EMAIL_FAILED',
]);
const SEVERITIES = Object.freeze(['INFO', 'WARN', 'SECURITY', 'ERROR']);

// Contract §2 defaults. EXEC_FAILED depends on the SQLSTATE, so the caller
// passes the mapped severity (utils/execErrors.js); its fallback is WARN.
const SECURITY_EVENTS = new Set([
  'BLOCKED', 'LOGIN_FAILED', 'LOCKOUT', 'ROLE_CHANGED', 'USER_DELETED',
  'CONNECTION_CREATED', 'CONNECTION_UPDATED', 'CONNECTION_DELETED',
  'INVITATION_CREATED', 'INVITATION_RESENT', 'INVITATION_REVOKED', 'INVITATION_ACCEPTED',
]);

function defaultSeverity(eventType) {
  if (SECURITY_EVENTS.has(eventType)) return 'SECURITY';
  if (eventType === 'PIPELINE_FAILED') return 'ERROR';
  if (eventType === 'EXEC_FAILED')     return 'WARN';
  if (eventType === 'INVITATION_EMAIL_FAILED') return 'WARN';
  return 'INFO';
}

// Result data must never reach the audit log, whatever the caller passes
const DATA_KEYS = new Set(['rows', 'result', 'result_rows', 'sample_rows', 'records']);
const SQL_KEYS  = new Set(['sql', 'previous_sql']);
const MAX_STRING = 20000;

function sanitizePayload(payload) {
  if (payload === null || payload === undefined) return {};
  const clean = redactValue(payload, {
    dropSecretKeys: true, dropKeys: DATA_KEYS, maxString: MAX_STRING, verbatimKeys: SQL_KEYS,
  });
  return clean && typeof clean === 'object' && !Array.isArray(clean) ? clean : { value: clean };
}

const newTraceId = () => crypto.randomUUID();

const toLatency = (ms) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : null);

async function record({
  traceId, workspaceId, userId = null, connectionId = null,
  eventType, severity, payload, latencyMs = null, transaction,
} = {}) {
  try {
    if (!workspaceId) throw new Error('workspaceId is required');
    if (!EVENT_TYPES.includes(eventType)) throw new Error(`Unknown audit event type '${eventType}'`);
    const sev = SEVERITIES.includes(severity) ? severity : defaultSeverity(eventType);
    const values = {
      trace_id:      traceId || newTraceId(),
      workspace_id:  workspaceId,
      user_id:       userId || null,
      connection_id: connectionId || null,
      event_type:    eventType,
      severity:      sev,
      payload:       sanitizePayload(payload),
      latency_ms:    toLatency(latencyMs),
    };
    return transaction ? await AuditEvent.create(values, { transaction }) : await AuditEvent.create(values);
  } catch (err) {
    logger.error('Audit write failed', { eventType, traceId, error: err.message });
    return null;
  }
}

module.exports = { EVENT_TYPES, SEVERITIES, defaultSeverity, sanitizePayload, newTraceId, record };
