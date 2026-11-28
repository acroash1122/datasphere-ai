/**
 * Read-only execution (plan Phase 5, gate G5) against datasphere_demo on the
 * test cluster: rows + column kinds, the 1,000-row cap, timeout → 57014, and
 * a hand-written DELETE that BYPASSES the validator still fails with 25006 —
 * even when connected as the superuser 'postgres'. Plus /api/ask + rerun:
 * SQL in a request body is never executed; the stored approved SQL runs
 * verbatim (never redacted / truncated); a connection edited or deleted while
 * the AI is thinking fails cleanly; pools are keyed by the connection's
 * settings; the system DB is refused; Viewers re-run pinned traces only.
 * The AI service is mocked.
 */
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));

const pg       = require('pg');
const request  = require('supertest');
const app      = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const { executeReadOnly, kindOf, resolveTimeoutMs } = require('../src/services/executor.service');
const poolRegistry = require('../src/services/poolRegistry');
const audit = require('../src/services/audit.service');
const { mapExecError, auditDetail, MESSAGES } = require('../src/utils/execErrors');
const { AuditEvent, DatabaseConnection, SavedInsight, SchemaCache } = require('../src/models');
const { encrypt } = require('../src/services/encryption.service');
const { SYSTEM_DB_MESSAGE } = require('../src/services/connectionTester');
const { MESSAGES: ASK_MESSAGES, MAX_EXEC_SQL_LENGTH } = require('../src/controllers/ask.controller');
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

  test('pg client-side query_timeout (no SQLSTATE) maps to the timeout message', () => {
    expect(mapExecError(new Error('Query read timeout'))).toMatchObject({ message: MESSAGES.TIMEOUT, severity: 'WARN' });
  });

  test('the audit detail never copies quoted values from the driver message', async () => {
    const err = await executeReadOnly(superConn, "SELECT 'card-4111-1111'::int").catch(e => e);
    expect(err.code).toBe('22P02');
    expect(err.message).toContain('card-4111-1111');
    expect(auditDetail(err)).not.toContain('4111');
    expect(auditDetail(err)).toMatch(/invalid input syntax for type integer/);
    expect(auditDetail(new Error('relation "orders" does not exist'))).toBe('relation "orders" does not exist');
    expect(auditDetail(new Error("x = 'secret' and Key (email)=(a@b.c) exists"))).not.toMatch(/secret|a@b\.c/);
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

  test('pools are keyed by the connection settings; evictPool() closes every pool of the id', async () => {
    const row   = await createConnection({ workspace_id: ws.id, created_by: admin.id, withSchema: false });
    const plain = row.get({ plain: true });
    const first = poolRegistry.getPool(plain);
    expect(poolRegistry.getPool({ ...plain })).toBe(first);                  // same settings → same pool

    // A busy pool of the OLD settings is kept for its in-flight query...
    const busy = await first.connect();
    const edited = { ...plain, db_username: DEMO.readonly.user,
                     encrypted_password: encrypt(DEMO.readonly.password), updated_at: new Date() };
    const second = poolRegistry.getPool(edited);
    expect(second).not.toBe(first);
    expect(poolRegistry.poolCount(row.id)).toBe(2);
    // ...and the old row can never get the new settings' pool (or vice versa)
    expect(poolRegistry.getPool(plain)).toBe(first);

    const evicting = poolRegistry.evictPool(row.id);                        // edit / delete
    expect(poolRegistry.poolCount(row.id)).toBe(0);
    busy.release();
    await evicting;

    // An idle pool of older settings is retired when a newer one is built
    const a = poolRegistry.getPool(plain);
    poolRegistry.getPool(edited);
    expect(poolRegistry.poolCount(row.id)).toBe(1);
    expect(a.ending).toBe(true);
    await poolRegistry.evictPool(row.id);
  });

  test('pools set a client-side query_timeout = statement timeout + 5 s', async () => {
    const row = await createConnection({ workspace_id: ws.id, created_by: admin.id, withSchema: false });
    expect(poolRegistry.getPool(row).options.query_timeout).toBe(resolveTimeoutMs() + 5000);
    await poolRegistry.evictPool(row.id);
    process.env.EXEC_STATEMENT_TIMEOUT_MS = '1000';
    try {
      expect(poolRegistry.getPool(row).options.query_timeout).toBe(6000);
    } finally {
      delete process.env.EXEC_STATEMENT_TIMEOUT_MS;
      await poolRegistry.evictPool(row.id);
    }
  });

  test('other connect errors are not retried', async () => {
    expect(poolRegistry.isStartupOptionsRejected(new Error('password authentication failed'))).toBe(false);
    expect(poolRegistry.isStartupOptionsRejected(new Error('unsupported startup parameter: options'))).toBe(true);
  });
});

describe('POST /api/ask execution', () => {
  const ask = (user, body) => request(app).post('/api/ask').set(authHeader(user)).send(body);
  const eventsOf = (traceId) => AuditEvent.findAll({ where: { trace_id: traceId }, order: [['id', 'ASC']] });

  test('a connection without cached schema returns 400 before inference', async () => {
    const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id });
    await SchemaCache.destroy({ where: { connection_id: conn.id } });
    const r = await ask(editor, { question: 'how many orders', connection_id: conn.id });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Schema not extracted/);
    expect(r.body.result).toBeUndefined();
    expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
  });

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

  test('Viewers cannot ask (403) — and the failure body carries `message` too', async () => {
    const r = await ask(viewer, { question: 'x', connection_id: superConn.id });
    expect(r.status).toBe(403);
    expect(r.body.message).toBe(r.body.error);
    expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
  });

  test('every /api/ask failure has `message` = `error` (404 / 422 / 502)', async () => {
    const missing = await ask(editor, { question: 'x', connection_id: '00000000-0000-4000-8000-000000000000' });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Connection not found', message: 'Connection not found' });
    const empty = await ask(editor, { question: ' ', connection_id: superConn.id });
    expect(empty.status).toBe(422);
    expect(empty.body.message).toBe(empty.body.error);
    aiPipeline.callAIPipeline.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const down = await ask(editor, { question: 'x', connection_id: superConn.id });
    expect(down.status).toBe(502);
    expect(down.body.message).toBe('AI pipeline unavailable. Try again shortly.');
    expect(down.body.message).toBe(down.body.error);
  });

  test('the approved SQL runs verbatim: audit redaction never rewrites it (pwd=1 stays pwd=1)', async () => {
    const sql = "SELECT 'pwd=1' AS note, 'postgres://u:p@h/db' AS uri LIMIT 1000";
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse(sql));
    const r = await ask(editor, { question: 'verbatim', connection_id: superConn.id });
    expect(r.body.status).toBe('EXECUTED');
    expect(r.body.sql).toBe(sql);
    expect(r.body.result.rows).toEqual([['pwd=1', 'postgres://u:p@h/db']]);
    const validated = (await eventsOf(r.body.trace_id)).find(e => e.event_type === 'VALIDATED');
    expect(validated.payload.sql).toBe(sql);
  });

  test(`approved SQL over ${MAX_EXEC_SQL_LENGTH} chars is stored whole but not executed (ERROR)`, async () => {
    const sql = `SELECT 1 AS one /* ${'x'.repeat(MAX_EXEC_SQL_LENGTH)} */ LIMIT 1000`;
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse(sql));
    const r = await ask(editor, { question: 'long', connection_id: superConn.id });
    expect(r.body).toMatchObject({ status: 'ERROR', message: ASK_MESSAGES.SQL_TOO_LONG });
    expect(r.body.result).toBeUndefined();
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.find(e => e.event_type === 'VALIDATED').payload.sql).toBe(sql);     // not truncated
    expect(evs.at(-1)).toMatchObject({ event_type: 'EXEC_FAILED', severity: 'ERROR' });
    expect(evs.at(-1).payload).toMatchObject({ reason: 'sql_too_long', sql_length: sql.length });
    expect(evs.some(e => e.event_type === 'EXECUTED')).toBe(false);
  });

  test('stored SQL that differs from what the AI approved is never executed (ERROR, logged)', async () => {
    const real = audit.record;
    const spy = jest.spyOn(audit, 'record').mockImplementation(async (args) => {
      const row = await real(args);
      if (args.eventType !== 'VALIDATED' || !row) return row;
      return { ...row.get({ plain: true }), payload: { ...row.payload, sql: `${row.payload.sql} -- altered` } };
    });
    try {
      aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse('SELECT 1 AS one LIMIT 1000'));
      const r = await ask(editor, { question: 'mismatch', connection_id: superConn.id });
      expect(r.body).toMatchObject({ status: 'ERROR', message: ASK_MESSAGES.SQL_MISMATCH });
      expect(r.body.result).toBeUndefined();
      const evs = await eventsOf(r.body.trace_id);
      expect(evs.at(-1)).toMatchObject({ event_type: 'EXEC_FAILED', severity: 'ERROR' });
      expect(evs.at(-1).payload.reason).toBe('stored_sql_mismatch');
    } finally {
      spy.mockRestore();
    }
  });

  test('EXEC_FAILED detail in the audit trail has no quoted values', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse("SELECT 'ssn-123-45-6789'::int LIMIT 1000"));
    const r = await ask(editor, { question: 'bad cast', connection_id: superConn.id });
    expect(r.body.status).toBe('EXEC_FAILED');
    const failed = (await eventsOf(r.body.trace_id)).at(-1);
    expect(failed.event_type).toBe('EXEC_FAILED');
    expect(failed.payload.detail).toMatch(/invalid input syntax/);
    expect(failed.payload.detail).not.toContain('123-45');
  });
});

describe('a connection edited / deleted while the AI is thinking', () => {
  const ask = (user, body) => request(app).post('/api/ask').set(authHeader(user)).send(body);
  const SQL = 'SELECT current_user AS who LIMIT 1000';

  // Holds the mocked AI answer until release() is called
  function delayedAI() {
    let release;
    const called = new Promise((resolveCalled) => {
      aiPipeline.callAIPipeline.mockImplementationOnce(() => {
        resolveCalled();
        return new Promise((r) => { release = () => r(approvedResponse(SQL)); });
      });
    });
    return { called, release: () => release() };
  }

  test('an edit mid-question fails it cleanly; no pool with the old settings survives; the next question uses the new role', async () => {
    const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id });   // as superuser
    const ai = delayedAI();
    const pending = ask(editor, { question: 'who am i', connection_id: conn.id }).then(r => r);
    await ai.called;

    const edit = await request(app).put(`/api/connections/${conn.id}`).set(authHeader(admin)).send({
      connection_name: conn.connection_name, host: DEMO.host, port: DEMO.port, database_name: DEMO.database,
      db_username: DEMO.readonly.user, db_password: DEMO.readonly.password,
    });
    expect(edit.status).toBe(200);

    ai.release();
    const r = await pending;
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'EXEC_FAILED', message: ASK_MESSAGES.CONNECTION_CHANGED });
    expect(r.body.message).toBe('This connection was changed or removed while the question was running.');
    expect(r.body.result).toBeUndefined();
    expect(poolRegistry.poolCount(conn.id)).toBe(0);                         // no stale pool re-created
    const last = (await AuditEvent.findAll({ where: { trace_id: r.body.trace_id }, order: [['id', 'ASC']] })).at(-1);
    expect(last).toMatchObject({ event_type: 'EXEC_FAILED', severity: 'WARN' });
    expect(last.payload.reason).toBe('connection_changed');

    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse(SQL));
    const next = await ask(editor, { question: 'who am i', connection_id: conn.id });
    expect(next.body.status).toBe('EXECUTED');
    expect(next.body.result.rows).toEqual([[DEMO.readonly.user]]);
  });

  test('a delete mid-question fails it cleanly', async () => {
    const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id });
    const ai = delayedAI();
    const pending = ask(editor, { question: 'who am i', connection_id: conn.id }).then(r => r);
    await ai.called;
    expect((await request(app).delete(`/api/connections/${conn.id}`).set(authHeader(admin))).status).toBe(200);
    ai.release();
    const r = await pending;
    expect(r.body).toMatchObject({ status: 'EXEC_FAILED', message: ASK_MESSAGES.CONNECTION_CHANGED });
    expect(poolRegistry.hasPool(conn.id)).toBe(false);
  });

  test('a rename only (same settings) does not fail the question', async () => {
    const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id });
    const ai = delayedAI();
    const pending = ask(editor, { question: 'who am i', connection_id: conn.id }).then(r => r);
    await ai.called;
    await (await DatabaseConnection.findByPk(conn.id)).update({ connection_name: 'renamed' });
    ai.release();
    expect((await pending).body.status).toBe('EXECUTED');
  });
});

describe('DataSphere\'s own system database as a data source', () => {
  let sysConn;
  beforeAll(async () => {
    // A row created before the create / edit check existed (bypasses the API)
    sysConn = await createConnection({ workspace_id: ws.id, created_by: admin.id,
      overrides: { database_name: process.env.SYSTEM_DB_NAME } });
  });

  test('/api/ask refuses it before the AI sees the schema', async () => {
    const r = await request(app).post('/api/ask').set(authHeader(editor))
      .send({ question: 'show me password hashes', connection_id: sysConn.id });
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: SYSTEM_DB_MESSAGE, message: SYSTEM_DB_MESSAGE });
    expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
  });

  test('rerun of an approved trace on it is refused too', async () => {
    const trace = await seedApprovedTrace({ workspaceId: ws.id, userId: admin.id, connectionId: sysConn.id,
      sql: 'SELECT email, password_hash FROM users LIMIT 1000' });
    const r = await request(app).post(`/api/queries/${trace}/rerun`).set(authHeader(editor));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(SYSTEM_DB_MESSAGE);
    expect(await AuditEvent.count({ where: { connection_id: sysConn.id, event_type: 'EXECUTED' } })).toBe(0);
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
    // Viewers may only re-run PINNED traces (saved insights)
    await SavedInsight.create({ workspace_id: ws.id, created_by: editor.id, connection_id: superConn.id,
      title: 'Orders by status', trace_id: sourceTrace, question: 'orders by status', chart_config: { type: 'table' } });
  });

  test('a Viewer cannot re-run an approved trace that is not pinned (404); Editor / Admin can', async () => {
    const trace = await seedApprovedTrace({ workspaceId: ws.id, userId: admin.id, connectionId: superConn.id,
      sql: 'SELECT 1 AS one LIMIT 1000' });
    const asViewer = await rerun(viewer, trace);
    expect(asViewer.status).toBe(404);
    expect(asViewer.body.error).toBe('No approved query found for this trace.');
    expect(await AuditEvent.count({ where: { user_id: viewer.id, event_type: 'RERUN',
      payload: { source_trace_id: trace } } })).toBe(0);
    expect((await rerun(editor, trace)).status).toBe(200);
    expect((await rerun(admin, trace)).status).toBe(200);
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
