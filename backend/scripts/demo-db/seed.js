#!/usr/bin/env node
/**
 * DataSphere AI — demo database seeder (plan step 0.4, API_CONTRACT.md §5)
 *
 *   npm run seed:demo        (= node scripts/demo-db/seed.js)
 *
 * 1. Creates the demo database if it does not exist (via the 'postgres' DB).
 * 2. Runs seed.sql in it (drops & recreates the demo tables, ~5k rows,
 *    read-only role datasphere_ro).
 * 3. Verifies: prints row counts, checks data consistency, and as
 *    datasphere_ro checks that SELECT works while writes are denied.
 *    Exits non-zero if any check FAILs.
 *
 * Env (all optional):
 *   DEMO_DB_HOST        default localhost
 *   DEMO_DB_PORT        default 5433
 *   DEMO_DB_ADMIN_USER  default postgres
 *   DEMO_DB_ADMIN_PASS  default none
 *   DEMO_DB_NAME        default datasphere_demo
 *   DEMO_RO_PASSWORD    default 'datasphere_ro_demo' (DEMO ONLY)
 *
 * Passwords are never printed.
 */
const fs     = require('fs');
const path   = require('path');
const { Client } = require('pg');

// ── Config ───────────────────────────────────────────────────────────────────
const HOST        = process.env.DEMO_DB_HOST || 'localhost';
const PORT        = parseInt(process.env.DEMO_DB_PORT, 10) || 5433;
const ADMIN_USER  = process.env.DEMO_DB_ADMIN_USER || 'postgres';
const ADMIN_PASS  = process.env.DEMO_DB_ADMIN_PASS || undefined;
const DB_NAME     = process.env.DEMO_DB_NAME || 'datasphere_demo';
const RO_USER     = 'datasphere_ro';
const RO_PASSWORD = process.env.DEMO_RO_PASSWORD || 'datasphere_ro_demo';

const SEED_FILE   = path.join(__dirname, 'seed.sql');
const DEMO_TABLES = ['customers', 'products', 'orders', 'order_items'];

function adminClient(database) {
  return new Client({ host: HOST, port: PORT, user: ADMIN_USER, password: ADMIN_PASS, database });
}

// seed.sql starts with a psql-only block (meta-commands such as \if) that the
// pg driver cannot run; seed.js passes the password through a session GUC instead.
function loadSeedSql() {
  const sql = fs.readFileSync(SEED_FILE, 'utf8');
  return sql.replace(/^-- psql-only:begin[\s\S]*?^-- psql-only:end.*$/m, '');
}

// ── Steps ────────────────────────────────────────────────────────────────────
async function ensureDatabase() {
  const client = adminClient('postgres');
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
    if (rowCount === 0) {
      await client.query(`CREATE DATABASE ${client.escapeIdentifier(DB_NAME)}`);
      console.log(`Created database "${DB_NAME}".`);
    } else {
      console.log(`Database "${DB_NAME}" exists — demo tables will be recreated.`);
    }
  } finally {
    await client.end();
  }
}

async function runSeed() {
  const client = adminClient(DB_NAME);
  await client.connect();
  try {
    await client.query("SELECT set_config('datasphere.ro_password', $1, false)", [RO_PASSWORD]);
    const started = Date.now();
    await client.query(loadSeedSql());
    console.log(`Ran seed.sql in ${Date.now() - started} ms.`);
  } finally {
    await client.end();
  }
}

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function verifyData() {
  const client = adminClient(DB_NAME);
  await client.connect();
  try {
    console.log('\nRow counts:');
    let total = 0;
    for (const t of DEMO_TABLES) {
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${client.escapeIdentifier(t)}`);
      total += rows[0].n;
      console.log(`  ${t.padEnd(12)} ${String(rows[0].n).padStart(5)}`);
    }
    console.log(`  ${'total'.padEnd(12)} ${String(total).padStart(5)}`);

    console.log('\nData checks:');
    check('~5k rows in total', total >= 4500 && total <= 6000, `${total} rows`);

    const { rows: [span] } = await client.query(
      'SELECT min(order_date)::text AS lo, max(order_date)::text AS hi FROM orders');
    check('order_date within 2024-01-01 .. 2025-12-31',
      span.lo >= '2024-01-01' && span.hi <= '2025-12-31', `${span.lo} .. ${span.hi}`);

    const { rows: [mismatch] } = await client.query(`
      SELECT count(*)::int AS n FROM orders o
      LEFT JOIN (SELECT order_id, sum(quantity * unit_price) AS s FROM order_items GROUP BY order_id) i
        ON i.order_id = o.id
      WHERE o.total <> COALESCE(i.s, 0)`);
    check('orders.total = SUM(quantity * unit_price)', mismatch.n === 0, `${mismatch.n} mismatches`);

    const { rows: regions } = await client.query('SELECT DISTINCT region FROM customers ORDER BY 1');
    check('regions are East/North/South/West',
      regions.map(r => r.region).join(',') === 'East,North,South,West');

    const { rows: statuses } = await client.query('SELECT DISTINCT status FROM orders ORDER BY 1');
    check('statuses are cancelled/completed/pending/shipped',
      statuses.map(r => r.status).join(',') === 'cancelled,completed,pending,shipped');
  } finally {
    await client.end();
  }
}

// Expects `sql` to fail with SQLSTATE `code`; anything else is a FAIL.
async function expectError(client, name, sql, code) {
  try {
    await client.query(sql);
    check(name, false, 'statement succeeded');
  } catch (err) {
    check(name, err.code === code, `SQLSTATE ${err.code}: ${err.message}`);
  }
}

async function verifyReadOnlyRole() {
  console.log(`\nRead-only role (${RO_USER}):`);
  const client = new Client({ host: HOST, port: PORT, user: RO_USER, password: RO_PASSWORD, database: DB_NAME });
  await client.connect();
  try {
    const { rows: [sel] } = await client.query(`
      SELECT count(*)::int AS n FROM orders o
      JOIN customers c ON c.id = o.customer_id`);
    check('SELECT with a join works', sel.n > 0, `${sel.n} rows`);

    const { rows: [ro] } = await client.query('SHOW transaction_read_only');
    check('session starts read-only (default_transaction_read_only)', ro.transaction_read_only === 'on');

    const { rows: [priv] } = await client.query(`
      SELECT count(*)::int AS n FROM pg_tables t
      WHERE t.schemaname = 'public'
        AND (has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'INSERT')
          OR has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'UPDATE')
          OR has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'DELETE')
          OR has_table_privilege(current_user, format('%I.%I', t.schemaname, t.tablename), 'TRUNCATE'))`);
    check('no INSERT/UPDATE/DELETE/TRUNCATE privilege on any table', priv.n === 0, `${priv.n} writable tables`);

    // Default session is read-only (25006). Force a READ WRITE transaction to
    // prove the privilege layer alone also stops writes (42501).
    await expectError(client, 'INSERT in default session is rejected (read-only)',
      "INSERT INTO products (name, category, price) VALUES ('x', 'x', 1)", '25006');

    for (const [name, sql] of [
      ['INSERT denied',       "INSERT INTO products (name, category, price) VALUES ('x', 'x', 1)"],
      ['UPDATE denied',       'UPDATE orders SET total = 0'],
      ['DELETE denied',       'DELETE FROM order_items'],
      ['CREATE TABLE denied', 'CREATE TABLE public.ro_probe (id int)'],
    ]) {
      await client.query('BEGIN READ WRITE');
      await expectError(client, `${name} even in a READ WRITE transaction`, sql, '42501');
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`Seeding demo DB "${DB_NAME}" on ${HOST}:${PORT} as ${ADMIN_USER}`);
  await ensureDatabase();
  await runSeed();
  await verifyData();
  await verifyReadOnlyRole();

  const failed = results.filter(ok => !ok).length;
  console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${results.length - failed}/${results.length} checks passed.`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  // pg error messages never contain the connection password.
  console.error(`FAIL: ${err.code ? `[${err.code}] ` : ''}${err.message}`);
  process.exit(1);
});
