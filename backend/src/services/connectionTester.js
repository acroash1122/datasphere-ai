const pg = require('pg');

/**
 * Test a connection (pg config object) and run the read-only privilege check
 * from the Module 2 connector (plan 1.4).
 *
 * Resolves { privilegeWarning } — a human-readable warning when the role is a
 * superuser or can INSERT / UPDATE / DELETE on any user table, otherwise null.
 * Rejects with the pg error when the database is unreachable or login fails.
 */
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
    return { privilegeWarning: privilegeWarningFrom(rows[0]) };
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = { testConnection, privilegeWarningFrom };
