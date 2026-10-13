const { Op }      = require('sequelize');
const logger      = require('../config/logger');
const { AuditEvent, User } = require('../models');
const { EVENT_TYPES, SEVERITIES } = require('../services/audit.service');
const { isUuid }  = require('../utils/uuid');

// Admin audit-log API (plan 6.5 / Phase 4, API_CONTRACT.md §3). Read-only —
// audit_events is append-only at the database level. Every query is scoped
// to req.user.workspaceId.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT     = 200;
const EXPORT_CAP    = 10000;
const DATE_ONLY_RE  = /^\d{4}-\d{2}-\d{2}$/;

class FilterError extends Error {}

// 'A,B' or ['A','B'] → ['A','B'] (each checked against `allowed`)
function listParam(value, allowed, name) {
  if (value === undefined || value === '') return null;
  const items = (Array.isArray(value) ? value : String(value).split(','))
    .map(s => String(s).trim().toUpperCase()).filter(Boolean);
  const bad = items.find(i => !allowed.includes(i));
  if (bad) throw new FilterError(`Unknown ${name} '${bad}'.`);
  return items.length ? items : null;
}

function dateParam(value, name, endOfDay = false) {
  if (value === undefined || value === '') return null;
  const s = String(value);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new FilterError(`'${name}' must be a date (ISO 8601).`);
  // A plain date in `to` includes that whole day
  if (endOfDay && DATE_ONLY_RE.test(s)) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

function uuidParam(value, name) {
  if (value === undefined || value === '') return null;
  if (!isUuid(String(value))) throw new FilterError(`'${name}' must be a UUID.`);
  return String(value);
}

// Query string → Sequelize where (always workspace-scoped)
function buildWhere(req) {
  const q = req.query;
  const where = { workspace_id: req.user.workspaceId };

  const types = listParam(q.event_type, EVENT_TYPES, 'event_type');
  if (types) where.event_type = { [Op.in]: types };
  const severities = listParam(q.severity, SEVERITIES, 'severity');
  if (severities) where.severity = { [Op.in]: severities };

  const userId  = uuidParam(q.user_id, 'user_id');
  if (userId) where.user_id = userId;
  const traceId = uuidParam(q.trace_id, 'trace_id');
  if (traceId) where.trace_id = traceId;

  const from = dateParam(q.from, 'from');
  const to   = dateParam(q.to, 'to', true);
  if (from || to) {
    where.created_at = {};
    if (from) where.created_at[Op.gte] = from;
    if (to)   where.created_at[DATE_ONLY_RE.test(String(q.to)) ? Op.lt : Op.lte] = to;
  }
  return where;
}

function positiveInt(value, fallback, max) {
  const n = parseInt(value, 10);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return max ? Math.min(n, max) : n;
}

const WITH_USER = { include: [{ model: User, as: 'User', attributes: ['name'], required: false }] };

function formatEvent(e) {
  return {
    id:            Number(e.id),          // BIGSERIAL arrives as a string
    trace_id:      e.trace_id,
    event_type:    e.event_type,
    severity:      e.severity,
    user_id:       e.user_id,
    user_name:     e.User ? e.User.name : null,   // null once the user is deleted
    connection_id: e.connection_id,
    payload:       e.payload,
    latency_ms:    e.latency_ms,
    created_at:    e.created_at,
  };
}

function handleError(res, err, label) {
  if (err instanceof FilterError) return res.status(400).json({ error: err.message });
  logger.error(label, { error: err.message });
  return res.status(500).json({ error: 'Internal server error.' });
}

// ── GET /api/audit ───────────────────────────────────────────────────────────
exports.listEvents = async (req, res) => {
  try {
    const where = buildWhere(req);
    const page  = positiveInt(req.query.page, 1);
    const limit = positiveInt(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const { rows, count } = await AuditEvent.findAndCountAll({
      where, ...WITH_USER,
      order:  [['created_at', 'DESC'], ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    return res.status(200).json({ events: rows.map(formatEvent), total: count, page, limit });
  } catch (err) {
    return handleError(res, err, 'List audit events error');
  }
};

// ── GET /api/audit/trace/:traceId ────────────────────────────────────────────
// The whole journey of one question, in the order it was written.
exports.getTrace = async (req, res) => {
  try {
    const { traceId } = req.params;
    if (!isUuid(traceId)) return res.status(404).json({ error: 'Trace not found' });
    const events = await AuditEvent.findAll({
      where: { trace_id: traceId, workspace_id: req.user.workspaceId },
      ...WITH_USER,
      order: [['id', 'ASC']],
    });
    if (events.length === 0) return res.status(404).json({ error: 'Trace not found' });
    return res.status(200).json({ events: events.map(formatEvent) });
  } catch (err) {
    return handleError(res, err, 'Get audit trace error');
  }
};

// ── CSV ──────────────────────────────────────────────────────────────────────
const CSV_COLUMNS = ['id', 'created_at', 'trace_id', 'event_type', 'severity', 'user_id', 'user_name',
                     'connection_id', 'latency_ms', 'payload'];

// RFC 4180 quoting + spreadsheet formula-injection guard (=, +, -, @, tab, CR)
function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString()
        : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const toCsv = (events) => [
  CSV_COLUMNS.join(','),
  ...events.map(e => CSV_COLUMNS.map(c => csvCell(e[c])).join(',')),
].join('\r\n') + '\r\n';

// ── GET /api/audit/export.csv ────────────────────────────────────────────────
// Same filters as the list, no paging (newest first, capped at 10,000 rows).
exports.exportCsv = async (req, res) => {
  try {
    const where  = buildWhere(req);
    const events = await AuditEvent.findAll({
      where, ...WITH_USER,
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit: EXPORT_CAP,
    });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="audit-log-${stamp}.csv"`);
    return res.status(200).send(toCsv(events.map(formatEvent)));
  } catch (err) {
    return handleError(res, err, 'Export audit CSV error');
  }
};

exports.csvCell = csvCell;
exports.toCsv   = toCsv;
