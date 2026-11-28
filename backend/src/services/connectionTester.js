const pg = require('pg');

/**
 * Test a connection (pg config object) and run the read-only privilege check
 * from the Module 2 connector (plan 1.4).
 *
 *   testConnection(config) → { privilegeWarning, isSuperuser, isSystemDatabase }
 *     privilegeWarning  human-readable warning when the role is a superuser or
 *                       can INSERT / UPDATE / DELETE on any user table, else null
 *     isSuperuser       pg_roles.rolsuper of the login role
 *     isSystemDatabase  the database carries DataSphere's own system-DB
 *                       fingerprint (see SYSTEM_DB_TABLES) — it must never be
 *                       used as a data source (users, password hashes, audit…)
 *   Rejects with the pg error when the database is unreachable or login fails;
 *   connectionFailureMessage(err) turns that into a safe, generic message.
 *
 *   isSystemDatabase(config)      → boolean (own client; used by schema refresh)
 *   isSystemSchema(schemaJson)    → boolean for a cached schema (ask / rerun)
 */
// Public tables that together identify a DataSphere system database. Checked
// in pg_class, which every role can read, so a role without SELECT on them is
// still recognised.
const SYSTEM_DB_TABLES = Object.freeze(['SequelizeMeta', 'audit_events', 'database_connections']);

const SYSTEM_DB_SQL = `
  SELECT count(DISTINCT c.relname)::int = ${SYSTEM_DB_TABLES.length} AS is_system_db
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND c.relname = ANY ($1::text[])
`;

const SYSTEM_DB_MESSAGE =
  "This is DataSphere's own system database and cannot be used as a data source.";

function isSystemSchema(schemaJson) {
  const names = new Set((schemaJson?.tables || []).map(t => t && t.name));
  return SYSTEM_DB_TABLES.every(t => names.has(t));
}

async function querySystemDb(client) {
  const { rows } = await client.query(SYSTEM_DB_SQL, [SYSTEM_DB_TABLES]);
  return Boolean(rows[0]?.is_system_db);
}

// ── Connection failures → generic categories ─────────────────────────────────
// The raw driver text ("connect ECONNREFUSED 10.0.0.5:6379", "server closed
// the connection unexpectedly", a TLS alert…) lets an admin form be used as a
// port scanner and can name internal hosts, so the response only says which
// broad category failed; the caller logs the raw error server-side.
const CONNECTION_FAILURES = Object.freeze({
  AUTH:        'Connection failed: authentication failed. Check the username and password.',
  UNREACHABLE: 'Connection failed: the host could not be reached or refused the connection. Check the host and port.',
  NO_DATABASE: 'Connection failed: the database does not exist. Check the database name.',
  TIMEOUT:     'Connection failed: the connection timed out. Check the host, port and firewall.',
  SSL:         'Connection failed: SSL/TLS problem. Check the SSL setting for this server.',
  OTHER:       'Connection failed. Check host, port, database name and credentials.',
});

function connectionFailureCategory(err) {
  const code = String(err?.code || '');
  const msg  = String(err?.message || '');
  if (code === '28P01' || code === '28000') return 'AUTH';
  if (code === '3D000') return 'NO_DATABASE';
  if (code === 'ETIMEDOUT' || /timeout|timed out/i.test(msg)) return 'TIMEOUT';
  if (/SSL|TLS|certificate|self[- ]signed/i.test(msg) || /^(ERR_SSL|ERR_TLS|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/.test(code)) {
    return 'SSL';
  }
  if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'EADDRNOTAVAIL'].includes(code)) {
    return 'UNREACHABLE';
  }
  return 'OTHER';
}

const connectionFailureMessage = (err) => CONNECTION_FAILURES[connectionFailureCategory(err)];
const PRIVILEGE_SQL = `
  SELECT
    COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS is_superuser,
    ARRAY(
      SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname)
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp%'
        AND (has_table_privilege(c.oid, 'INSERT')
          OR has_table_privilege(c.oid, 'UPDATE')
          OR has_table_privilege(c.oid, 'DELETE'))
      ORDER BY 1
    ) AS writable_tables
`;

const ADVICE = 'Use a read-only role (SELECT only) for DataSphere.';

function privilegeWarningFrom({ is_superuser, writable_tables }) {
  if (is_superuser) {
    return `This database role is a superuser and can modify or delete any data. ${ADVICE}`;
  }
  const tables = writable_tables || [];
  if (tables.length === 0) return null;
  const sample = tables.slice(0, 5).join(', ') + (tables.length > 5 ? ', ...' : '');
  return `This database role can INSERT, UPDATE or DELETE on ${tables.length} table(s) (${sample}). ${ADVICE}`;
}

async function testConnection(config) {
  const client = new pg.Client(config);
  try {
    await client.connect();
    await client.query('SELECT 1');   // Ping test
    const { rows } = await client.query(PRIVILEGE_SQL);
    return {
      privilegeWarning: privilegeWarningFrom(rows[0]),
      isSuperuser:      Boolean(rows[0]?.is_superuser),
      isSystemDatabase: await querySystemDb(client),
    };
  } finally {
    await client.end().catch(() => {});
  }
}

async function isSystemDatabase(config) {
  const client = new pg.Client(config);
  try {
    await client.connect();
    return await querySystemDb(client);
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = {
  SYSTEM_DB_TABLES, SYSTEM_DB_MESSAGE, CONNECTION_FAILURES,
  testConnection, privilegeWarningFrom, isSystemDatabase, isSystemSchema,
  connectionFailureCategory, connectionFailureMessage,
};
