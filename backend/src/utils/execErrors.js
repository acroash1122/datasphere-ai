/**
 * Maps an executeReadOnly() failure to what the user sees and how it is
 * audited (plan Phase 5 error table, API_CONTRACT.md §3).
 *
 *   mapExecError(err) → { sqlstate, message, severity, suggest_refresh }
 *
 *   57014           statement timeout   → "Query took over 30 s, ..."        WARN
 *   (no SQLSTATE)   pg query_timeout    → same message                        WARN
 *   25006           write in READ ONLY  → "Blocked for safety"                SECURITY
 *   42P01 / 42703   unknown table / col → "Schema may have changed — ..."    WARN (+ suggest_refresh)
 *   class 08 / net  cannot reach the DB → generic connection message          ERROR
 *   anything else                       → generic message                     WARN
 *
 * The user-facing message never contains PostgreSQL's own text (it can name
 * internal objects); the audit payload keeps a trimmed copy for admins with
 * quoted VALUES removed (auditDetail) — 'invalid input syntax for type
 * integer: "<value>"' would otherwise copy row data into the audit log.
 */
const SQLSTATE_RE = /^[0-9A-Z]{5}$/;

const isSqlState = (code) => typeof code === 'string' && SQLSTATE_RE.test(code);

const MESSAGES = {
  TIMEOUT:    'Query took over 30 s, try a narrower question',
  READ_ONLY:  'Blocked for safety',
  SCHEMA:     'Schema may have changed — refresh the schema',
  CONNECTION: 'Could not reach the database. Check the connection settings and try again.',
  PRIVILEGE:  'The database role is not allowed to read this data.',
  GENERIC:    'The query could not be executed on the database.',
};

function mapExecError(err) {
  const code = err && err.code;
  const sqlstate = isSqlState(code) ? code : null;

  // 57014 = statement_timeout on the server; 'Query read timeout' = pg's
  // client-side query_timeout backstop (poolRegistry.js), no SQLSTATE
  if (sqlstate === '57014' || (!sqlstate && /^Query read timeout$/i.test(err?.message || ''))) {
    return { sqlstate, message: MESSAGES.TIMEOUT, severity: 'WARN', suggest_refresh: false };
  }
  if (sqlstate === '25006') {
    return { sqlstate, message: MESSAGES.READ_ONLY, severity: 'SECURITY', suggest_refresh: false };
  }
  if (sqlstate === '42P01' || sqlstate === '42703') {
    return { sqlstate, message: MESSAGES.SCHEMA, severity: 'WARN', suggest_refresh: true };
  }
  if (sqlstate === '42501') {
    return { sqlstate, message: MESSAGES.PRIVILEGE, severity: 'WARN', suggest_refresh: false };
  }
  // Connection-class SQLSTATEs, bad login / database, or a socket-level error
  // (ECONNREFUSED, ETIMEDOUT... or pg's 'Connection terminated' without a code)
  const networkish = !sqlstate &&
    (Boolean(code) || /timeout|ECONN|ENOTFOUND|EHOSTUNREACH|terminated/i.test(err?.message || ''));
  if ((sqlstate && sqlstate.startsWith('08')) || sqlstate === '28P01' || sqlstate === '3D000' || networkish) {
    return { sqlstate, message: MESSAGES.CONNECTION, severity: 'ERROR', suggest_refresh: false };
  }
  return { sqlstate, message: MESSAGES.GENERIC, severity: 'WARN', suggest_refresh: false };
}

// Quoted values in driver messages: '...: "<value>"' (invalid input syntax,
// out of range, invalid enum value...) and any '<single-quoted literal>'.
// Identifiers such as relation "orders" (no colon before them) are kept.
const COLON_QUOTED_RE  = /:\s*"(?:[^"]|"")*"/g;
const SINGLE_QUOTED_RE = /'(?:[^']|'')*'/g;
const KEY_VALUE_RE     = /\)=\((?:[^()]|\([^()]*\))*\)/g;     // Key (col)=(value)

// A short, secret- and value-free copy of the driver message for the audit payload
function auditDetail(err) {
  const msg = String(err?.message || '')
    .replace(COLON_QUOTED_RE, ': "[value]"')
    .replace(SINGLE_QUOTED_RE, "'[value]'")
    .replace(KEY_VALUE_RE, ')=([value])')
    .slice(0, 300);
  return msg || null;
}

module.exports = { MESSAGES, isSqlState, mapExecError, auditDetail };
