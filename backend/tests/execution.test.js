/**
 * Read-only execution (plan Phase 5, gate G5) against datasphere_demo on the
 * test cluster: rows + column kinds, the 1,000-row cap, timeout → 57014, and
 * a hand-written DELETE that BYPASSES the validator still fails with 25006 —
 * even when connected as the superuser 'postgres'. Plus /api/ask + rerun:
 * SQL in a request body is never executed. The AI service is mocked.
 */
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));

const pg       = require('pg');
const request  = require('supertest');
const app      = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const { executeReadOnly, kindOf, resolveTimeoutMs } = require('../src/services/executor.service');
const poolRegistry = require('../src/services/poolRegistry');
const { mapExecError, MESSAGES } = require('../src/utils/execErrors');
const { AuditEvent, DatabaseConnection } = require('../src/models');
const { encrypt } = require('../src/services/encryption.service');
const {
  DEMO, resetData, createWorkspace, createUser, authHeader, createConnection, closeAll,
} = require('./helpers/fixtures');
const { approvedResponse, blockedResponse, seedApprovedTrace } = require('./helpers/pipeline');

let ws, admin, editor, viewer, superConn, roConn, otherAdmin;

// Ground truth straight from the demo DB (separate client, not the executor)
async function demoScalar(sql) {
  const c = new pg.Client({ host: DEMO.host, port: DEMO.port, database: DEMO.database,
    user: DEMO.superuser.user, password: DEMO.superuser.password });
  await c.connect();
  try { return (await c.query(sql)).rows[0]; } finally { await c.end(); }
}

beforeAll(async () => {
  await resetData();
  ws     = await createWorkspace('Exec Workspace');
  admin  = await createUser({ role: 'ROLE_ADMIN',  workspace: ws });
  editor = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
  otherAdmin = await createUser({ role: 'ROLE_ADMIN' });                  // another workspace
  superConn = await createConnection({ workspace_id: ws.id, created_by: admin.id });   // as 'postgres'
  roConn    = await createConnection({ workspace_id: ws.id, created_by: admin.id, overrides: {
    db_username: DEMO.readonly.user, encrypted_password: encrypt(DEMO.readonly.password) } });
});
afterAll(closeAll);
beforeEach(() => aiPipeline.callAIPipeline.mockReset());

describe('executeReadOnly()', () => {
  test('a SELECT returns array rows with column kinds (number / date / boolean / text)', async () => {
    const r = await executeReadOnly(superConn, `
      SELECT c.region, COUNT(*) AS orders, SUM(o.total) AS revenue, MIN(o.order_date) AS first_order,
             date_trunc('month', MIN(o.order_date)::timestamp) AS first_month, BOOL_OR(o.total > 0) AS any_positive
      FROM orders o JOIN customers c ON c.id = o.customer_id
      GROUP BY c.region ORDER BY c.region LIMIT 1000`);
    expect(r.columns).toEqual([
      { name: 'region', kind: 'text' }, { name: 'orders', kind: 'number' }, { name: 'revenue', kind: 'number' },
      { name: 'first_order', kind: 'date' }, { name: 'first_month', kind: 'date' },
      { name: 'any_positive', kind: 'boolean' },
    ]);
    expect(r.rows).toHaveLength(4);
    const [region, orders, revenue, firstOrder, firstMonth, anyPositive] = r.rows[0];
    expect(typeof region).toBe('string');
    expect(typeof orders).toBe('number');                      // int8 → Number
    expect(typeof revenue).toBe('number');                     // numeric → Number
    expect(firstOrder).toMatch(/^\d{4}-\d{2}-\d{2}$/);          // date stays a calendar date
    expect(firstMonth).toMatch(/^\d{4}-\d{2}-01T00:00:00\.000Z$/);
    expect(anyPositive).toBe(true);
    expect(r).toMatchObject({ rowCount: 4, truncated: false, durationMs: expect.any(Number) });
    const truth = await demoScalar('SELECT COUNT(*)::int AS n FROM orders');
    expect(r.rows.reduce((s, row) => s + row[1], 0)).toBe(truth.n);
  });

  test('duplicate column names survive (rows are arrays)', async () => {
    const r = await executeReadOnly(superConn, 'SELECT 1 AS x, 2 AS x');
    expect(r.columns.map(c => c.name)).toEqual(['x', 'x']);
    expect(r.rows).toEqual([[1, 2]]);
  });

  test('the session is read-only at login (startup option) and inside the transaction', async () => {
    const r = await executeReadOnly(superConn,
      "SELECT current_setting('default_transaction_read_only') AS session_ro, current_setting('transaction_read_only') AS tx_ro");
    expect(r.rows[0]).toEqual(['on', 'on']);
  });

  test('GATE G5: a hand-written DELETE (validator bypassed) fails with 25006 even as superuser', async () => {
    const before = await demoScalar('SELECT COUNT(*)::int AS n FROM orders');
    const err = await executeReadOnly(superConn, "DELETE FROM orders WHERE status = 'cancelled'").catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('25006');
    expect(mapExecError(err)).toMatchObject({ message: 'Blocked for safety', severity: 'SECURITY' });
    expect((await demoScalar('SELECT COUNT(*)::int AS n FROM orders')).n).toBe(before.n);
  });

  test.each([
    ['INSERT', "INSERT INTO products (name, category, price) VALUES ('x', 'y', 1)"],
    ['UPDATE', 'UPDATE orders SET total = 0'],
    ['DDL',    'DROP TABLE order_items'],
    ['writable CTE', 'WITH d AS (DELETE FROM order_items RETURNING *) SELECT COUNT(*) FROM d'],
  ])('%s is refused by PostgreSQL (25006)', async (_label, sql) => {
    await expect(executeReadOnly(superConn, sql)).rejects.toMatchObject({ code: '25006' });
  });

  test('statement smuggling cannot escape the READ ONLY transaction (one statement only)', async () => {
    const err = await executeReadOnly(superConn,
      'SELECT 1; COMMIT; SET default_transaction_read_only = off; DELETE FROM order_items').catch(e => e);
    expect(err.code).toBe('42601');            // "cannot insert multiple commands into a prepared statement"
    expect((await demoScalar('SELECT COUNT(*)::int AS n FROM order_items')).n).toBeGreaterThan(0);
  });

  test('the datasphere_ro role can SELECT', async () => {
    const r = await executeReadOnly(roConn, 'SELECT COUNT(*) AS n FROM customers');
    expect(r.rows[0][0]).toBeGreaterThan(0);
  });

  test('timeout maps to 57014 (timeout shortened for the test)', async () => {
    const started = Date.now();
    const err = await executeReadOnly(superConn, 'SELECT pg_sleep(5)', { statementTimeoutMs: 300 }).catch(e => e);
    expect(err.code).toBe('57014');
    expect(Date.now() - started).toBeLessThan(4000);
    expect(mapExecError(err)).toEqual({ sqlstate: '57014', message: 'Query took over 30 s, try a narrower question',
      severity: 'WARN', suggest_refresh: false });
    // the pooled client is reusable afterwards
    expect((await executeReadOnly(superConn, 'SELECT 1')).rows).toEqual([[1]]);
  });

  test('the default timeout is 30 s; bad overrides fall back to it', () => {
    expect(resolveTimeoutMs()).toBe(30000);
    expect(resolveTimeoutMs(1000)).toBe(1000);
    expect(resolveTimeoutMs('1; DROP TABLE x')).toBe(30000);
    expect(resolveTimeoutMs(-5)).toBe(30000);
  });

  test('1,000-row cap: truncated at 1,000; 999 rows are not truncated', async () => {
    const big = await executeReadOnly(superConn, 'SELECT g FROM generate_series(1, 5000) AS g');
    expect(big.rows).toHaveLength(1000);
    expect(big).toMatchObject({ rowCount: 1000, truncated: true });
    const exact = await executeReadOnly(superConn, 'SELECT g FROM generate_series(1, 1000) AS g');
    expect(exact.truncated).toBe(true);
    const small = await executeReadOnly(superConn, 'SELECT g FROM generate_series(1, 999) AS g');
    expect(small).toMatchObject({ rowCount: 999, truncated: false });
  });

  test('unknown table / column → suggest_refresh', async () => {
    const t = await executeReadOnly(superConn, 'SELECT * FROM no_such_table').catch(e => e);
    const c = await executeReadOnly(superConn, 'SELECT no_such_column FROM orders').catch(e => e);
    for (const err of [t, c]) {
      expect(mapExecError(err)).toMatchObject({ message: MESSAGES.SCHEMA, severity: 'WARN', suggest_refresh: true });
    }
    expect([t.code, c.code]).toEqual(['42P01', '42703']);
  });

  test('other errors get a generic message (no PostgreSQL internals)', async () => {
    const err = await executeReadOnly(superConn, 'SELECT 1 / 0').catch(e => e);
    expect(mapExecError(err).message).toBe(MESSAGES.GENERIC);
    expect(mapExecError(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' })))
      .toMatchObject({ sqlstate: null, message: MESSAGES.CONNECTION, severity: 'ERROR' });
  });

  test('empty SQL is refused before touching the database', async () => {
    await expect(executeReadOnly(superConn, '  ')).rejects.toThrow(/No approved SQL/);
  });

  test('kindOf covers timestamptz, time and numeric', () => {
    expect([kindOf(1184), kindOf(1083), kindOf(1700), kindOf(16), kindOf(25)])
      .toEqual(['date', 'text', 'number', 'boolean', 'text']);
  });
});

describe('PgBouncer fallback (startup options rejected)', () => {
  test('retries once without the option and remembers it until the pool is evicted', async () => {
    const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id, withSchema: false });
    const pool = poolRegistry.getPool(conn);
    expect(pool.options.options).toBe(poolRegistry.READ_ONLY_STARTUP_OPTIONS);
    jest.spyOn(pool, 'connect').mockRejectedValueOnce(
      Object.assign(new Error('unsupported startup parameter: options'), { code: '08P01' }));

    const client = await poolRegistry.connectClient(conn);
    client.release();
    expect(poolRegistry.usesStartupOptions(conn.id)).toBe(false);
    const rebuilt = poolRegistry.getPool(conn);
    expect(rebuilt).not.toBe(pool);
    expect(rebuilt.options.options).toBeUndefined();

    // BEGIN READ ONLY still protects the connection without the startup option
    await expect(executeReadOnly(conn, 'DELETE FROM order_items')).rejects.toMatchObject({ code: '25006' });

    await poolRegistry.evictPool(conn.id);                   // edit / delete → try the option again
    expect(poolRegistry.usesStartupOptions(conn.id)).toBe(true);
  });

  test('other connect errors are not retried', async () => {
    expect(poolRegistry.isStartupOptionsRejected(new Error('password authentication failed'))).toBe(false);
    expect(poolRegistry.isStartupOptionsRejected(new Error('unsupported startup parameter: options'))).toBe(true);
  });
});

describe('POST /api/ask execution', () => {
  const ask = (user, body) => request(app).post('/api/ask').set(authHeader(user)).send(body);
  const eventsOf = (traceId) => AuditEvent.findAll({ where: { trace_id: traceId }, order: [['id', 'ASC']] });

  test('APPROVED DELETE (validator missed it) → EXEC_FAILED, "Blocked for safety", SECURITY event', async () => {
    const before = await demoScalar('SELECT COUNT(*)::int AS n FROM orders');
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse("DELETE FROM orders WHERE status = 'cancelled'"));
    const r = await ask(editor, { question: 'delete cancelled orders', connection_id: superConn.id });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'EXEC_FAILED', message: 'Blocked for safety' });
    expect(r.body.result).toBeUndefined();
    const failed = (await eventsOf(r.body.trace_id)).at(-1);
    expect(failed).toMatchObject({ event_type: 'EXEC_FAILED', severity: 'SECURITY' });
    expect(failed.payload).toMatchObject({ sqlstate: '25006', message: 'Blocked for safety' });
    expect((await demoScalar('SELECT COUNT(*)::int AS n FROM orders')).n).toBe(before.n);
  });

  test('a timeout on the ask path → EXEC_FAILED with WARN', async () => {
    process.env.EXEC_STATEMENT_TIMEOUT_MS = '300';
    try {
      aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse('SELECT pg_sleep(3)'));
      const r = await ask(editor, { question: 'slow', connection_id: superConn.id });
      expect(r.body).toMatchObject({ status: 'EXEC_FAILED', message: MESSAGES.TIMEOUT });
      expect((await eventsOf(r.body.trace_id)).at(-1)).toMatchObject({ event_type: 'EXEC_FAILED', severity: 'WARN' });
    } finally {
      delete process.env.EXEC_STATEMENT_TIMEOUT_MS;
    }
  });

  test('a schema error suggests a refresh', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse('SELECT revenue FROM orders LIMIT 1000'));
    const r = await ask(editor, { question: 'revenue', connection_id: superConn.id });
    expect(r.body).toMatchObject({ status: 'EXEC_FAILED', message: MESSAGES.SCHEMA, suggest_refresh: true });
  });

  test('raw SQL in the /api/ask body is ignored — only the validator\'s SQL runs', async () => {
    const before = await demoScalar('SELECT COUNT(*)::int AS n FROM order_items');
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse('SELECT 1 AS one LIMIT 1000'));
    const r = await ask(editor, { question: 'one', connection_id: superConn.id,
      sql: 'DELETE FROM order_items', sql_query: 'DROP TABLE order_items', approved_sql: 'TRUNCATE order_items' });
    expect(r.body.status).toBe('EXECUTED');
    expect(r.body.sql).toBe('SELECT 1 AS one LIMIT 1000');
    expect(r.body.result.rows).toEqual([[1]]);
    expect(aiPipeline.callAIPipeline.mock.calls[0][0]).toBe('one');
    expect((await demoScalar('SELECT COUNT(*)::int AS n FROM order_items')).n).toBe(before.n);
  });

  test('a BLOCKED verdict is never executed', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(blockedResponse('SELECT pg_sleep(30)'));
    const started = Date.now();
    const r = await ask(editor, { question: 'x', connection_id: superConn.id });
    expect(r.body.status).toBe('BLOCKED');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('Viewers cannot ask (403)', async () => {
    const r = await ask(viewer, { question: 'x', connection_id: superConn.id });
    expect(r.status).toBe(403);
    expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
  });
});

describe('POST /api/queries/:traceId/rerun', () => {
  const rerun = (user, traceId, body) => {
    const req = request(app).post(`/api/queries/${traceId}/rerun`).set(authHeader(user));
    return body ? req.send(body) : req;
  };
  let sourceTrace;

  beforeAll(async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(
      approvedResponse('SELECT status, COUNT(*) AS n FROM orders GROUP BY status ORDER BY status LIMIT 1000'));
    const r = await request(app).post('/api/ask').set(authHeader(editor))
      .send({ question: 'orders by status', connection_id: superConn.id });
    expect(r.body.status).toBe('EXECUTED');
    sourceTrace = r.body.trace_id;
  });

  test('re-executes the approved SQL under a NEW trace (RERUN + EXECUTED), body ignored', async () => {
    const before = await demoScalar('SELECT COUNT(*)::int AS n FROM orders');
    const r = await rerun(viewer, sourceTrace, { sql: 'DELETE FROM orders', sql_query: 'DROP TABLE orders' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      source_trace_id: sourceTrace, status: 'EXECUTED', question: 'orders by status', connection_id: superConn.id,
      sql: 'SELECT status, COUNT(*) AS n FROM orders GROUP BY status ORDER BY status LIMIT 1000',
    });
    expect(r.body.trace_id).not.toBe(sourceTrace);
    expect(r.body.result.columns).toEqual([{ name: 'status', kind: 'text' }, { name: 'n', kind: 'number' }]);
    expect(r.body.result.rows).toHaveLength(4);
    expect((await demoScalar('SELECT COUNT(*)::int AS n FROM orders')).n).toBe(before.n);

    const evs = await AuditEvent.findAll({ where: { trace_id: r.body.trace_id }, order: [['id', 'ASC']] });
    expect(evs.map(e => e.event_type)).toEqual(['RERUN', 'EXECUTED']);
    expect(evs.every(e => e.user_id === viewer.id && e.payload.source_trace_id === sourceTrace)).toBe(true);
    expect(evs[1].payload).not.toHaveProperty('rows');
  });

  test('a trace with no APPROVED VALIDATED event → 404 (e.g. blocked)', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(blockedResponse('DELETE FROM orders'));
    const blocked = await request(app).post('/api/ask').set(authHeader(editor))
      .send({ question: 'delete', connection_id: superConn.id });
    expect((await rerun(editor, blocked.body.trace_id)).status).toBe(404);
  });

  test('unknown / malformed trace → 404', async () => {
    expect((await rerun(editor, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await rerun(editor, 'not-a-uuid')).status).toBe(404);
  });

  test('another workspace cannot rerun the trace (404)', async () => {
    const r = await rerun(otherAdmin, sourceTrace);
    expect(r.status).toBe(404);
    expect(await AuditEvent.count({ where: { workspace_id: otherAdmin.workspace_id, event_type: 'RERUN' } })).toBe(0);
  });

  test('a soft-deleted connection → 404', async () => {
    const conn  = await createConnection({ workspace_id: ws.id, created_by: admin.id, withSchema: false });
    const trace = await seedApprovedTrace({ workspaceId: ws.id, userId: admin.id, connectionId: conn.id, sql: 'SELECT 1' });
    expect((await rerun(editor, trace)).status).toBe(200);
    await (await DatabaseConnection.findByPk(conn.id)).destroy();
    expect((await rerun(editor, trace)).body).toEqual({ error: 'Connection not found' });
  });
});
