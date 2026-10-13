const { types }         = require('pg');
const { connectClient } = require('./poolRegistry');
const { isSqlState }    = require('../utils/execErrors');

/**
 * Read-only execution of APPROVED SQL on a user database (plan Phase 5 / 5.1).
 *
 *   executeReadOnly(conn, approvedSql, { statementTimeoutMs? })
 *     → { columns: [{ name, kind }], rows: [[...]], rowCount, truncated, durationMs }
 *
 * Execution lives in Node because only Node can decrypt credentials. It is the
 * second, independent lock after the validator — even if the validator misses
 * something, PostgreSQL itself refuses to write:
 *   1. the session is read-only at login (startup option, poolRegistry.js);
 *   2. the transaction is BEGIN READ ONLY;
 *   3. the transaction ALWAYS ends in ROLLBACK (nothing is ever committed);
 *   4. the demo connects as datasphere_ro (SELECT only).
 * The statement runs over the EXTENDED query protocol, which accepts exactly
 * one statement — so 'SELECT 1; COMMIT; DELETE ...' cannot escape the READ
 * ONLY transaction even if it got past the validator.
 *
 * Callers must pass SQL taken from an APPROVED VALIDATED audit event or the
 * validator's verdict — never SQL from the client.
 */
const ROW_CAP = 1000;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS     = 10 * 60 * 1000;

// Column kinds by type OID — exactly what the chart recommender needs
const NUMERIC  = new Set([20, 21, 23, 700, 701, 1700]);  // int8, int2, int4, float4, float8, numeric
const TEMPORAL = new Set([1082, 1114, 1184]);            // date, timestamp, timestamptz
const BOOLEAN  = 16;                                      // (1083 time, 1186 interval, ... → text)
const kindOf = (oid) => (NUMERIC.has(oid) ? 'number' : TEMPORAL.has(oid) ? 'date'
  : oid === BOOLEAN ? 'boolean' : 'text');

// Per-query type parsers (never changed globally — the system DB keeps pg's defaults)
const identity = (v) => v;
const toNumber = (v) => Number(v);                       // numeric / bigint arrive as strings
// timestamp WITHOUT time zone: read as UTC so the value does not shift with
// the Node server's local zone
const timestampAsUtc = (v) => {
  const d = new Date(`${v.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
};
const PARSERS = {
  20:   toNumber,         // int8 (count(*), sum(int))  — precision above 2^53 is lost
  1700: toNumber,         // numeric
  1082: identity,         // date → 'YYYY-MM-DD' (no local-midnight shift)
  1114: timestampAsUtc,   // timestamp → ISO string
  1083: identity,         // time
  1186: identity,         // interval → '1 day 02:00:00' instead of an object
  114:  identity,         // json  → keep the text for the grid
  3802: identity,         // jsonb
  17:   identity,         // bytea → '\x...' instead of a Buffer
};
const chartTypes = {
  getTypeParser: (oid, format) => PARSERS[oid] || types.getTypeParser(oid, format),
};

function resolveTimeoutMs(override) {
  const raw = override ?? process.env.EXEC_STATEMENT_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS;
  const ms  = Number(raw);
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_TIMEOUT_MS) return DEFAULT_TIMEOUT_MS;
  return ms;
}

async function executeReadOnly(conn, approvedSql, { statementTimeoutMs } = {}) {
  if (typeof approvedSql !== 'string' || approvedSql.trim() === '') {
    throw new Error('No approved SQL to execute.');
  }
  const timeoutMs = resolveTimeoutMs(statementTimeoutMs);

  const client  = await connectClient(conn);
  const started = Date.now();
  let broken = null;
  try {
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);   // integer ms, validated above
    const res = await client.query({
      text:      approvedSql,
      rowMode:   'array',          // arrays: duplicate column names can't overwrite each other
      types:     chartTypes,
      queryMode: 'extended',       // one statement only
    });
    const allRows = res.rows || [];
    return {
      columns:    (res.fields || []).map(f => ({ name: f.name, kind: kindOf(f.dataTypeID) })),
      rows:       allRows.length > ROW_CAP ? allRows.slice(0, ROW_CAP) : allRows,   // defensive cap
      rowCount:   Math.min(allRows.length, ROW_CAP),
      truncated:  allRows.length >= ROW_CAP,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    broken = err;
    throw err;
  } finally {
    await client.query('ROLLBACK').catch(() => {});    // never COMMIT: nothing to keep
    // SQL errors carry a 5-char SQLSTATE (25006, 57014...) and leave the
    // connection usable; socket errors (ECONNRESET...) also have a code, so
    // test the format, then destroy the client instead of returning it.
    client.release(broken && !isSqlState(broken.code) ? broken : undefined);
  }
}

module.exports = { ROW_CAP, DEFAULT_TIMEOUT_MS, kindOf, chartTypes, resolveTimeoutMs, executeReadOnly };
