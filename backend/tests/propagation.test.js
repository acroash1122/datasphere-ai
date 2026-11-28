/**
 * What reaches the app when the connected database server changes (e.g. in pgAdmin).
 *
 *   Data changes (INSERT / UPDATE / DELETE) → visible on the very next question
 *     and on every re-run of a pinned insight (results are never cached).
 *   Schema changes (ADD / DROP column, new table) → the cached schema is a
 *     snapshot: the AI keeps receiving the old structure until a refresh;
 *     a dropped column surfaces as EXEC_FAILED with suggest_refresh.
 *
 * Runs against a scratch database on the test cluster; the AI service is mocked.
 */
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));

const pg         = require('pg');
const request    = require('supertest');
const app        = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const {
  DEMO, resetData, createWorkspace, createUser, authHeader, createConnection, closeAll,
} = require('./helpers/fixtures');
const { approvedResponse } = require('./helpers/pipeline');
const { SavedInsight } = require('../src/models');

const SCRATCH_DB = `datasphere_propagation_${process.pid}`;
const REVENUE_SQL = 'SELECT region, SUM(total) AS revenue FROM shop_orders GROUP BY region ORDER BY region LIMIT 1000';
const DISCOUNT_SQL = 'SELECT region, SUM(discount) AS discount FROM shop_orders GROUP BY region ORDER BY region LIMIT 1000';

const adminClient = (database) => new pg.Client({
  host: DEMO.host, port: DEMO.port, database,
  user: DEMO.superuser.user, password: DEMO.superuser.password,
});

// Plays the part of someone editing the database in pgAdmin
async function pgAdmin(sql) {
  const client = adminClient(SCRATCH_DB);
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

let ws, editor, viewer, conn;
const ask = (sql, question = 'revenue by region') => {
  aiPipeline.callAIPipeline.mockResolvedValueOnce(approvedResponse(sql));
  return request(app).post('/api/ask').set(authHeader(editor)).send({ question, connection_id: conn.id });
};
// A Viewer re-runs what an Editor pinned (Viewers may only re-run pinned traces)
const pin = (traceId) => SavedInsight.findOrCreate({
  where: { trace_id: traceId, workspace_id: ws.id },
  defaults: { created_by: editor.id, connection_id: conn.id, title: 'pinned', chart_config: { type: 'table' } },
});
const rerun = async (traceId, user = viewer) => {
  await pin(traceId);
  return request(app).post(`/api/queries/${traceId}/rerun`).set(authHeader(user)).send({});
};
const asObject = (result) => Object.fromEntries(result.rows.map(([k, v]) => [k, v]));
const cachedColumns = async (table) => {
  const res = await request(app).get(`/api/connections/${conn.id}/schema`).set(authHeader(editor));
  return res.body.schema.tables.find(t => t.name === table)?.columns.map(c => c.name);
};
const schemaSentToAI = () => aiPipeline.callAIPipeline.mock.calls.at(-1)[1];

beforeAll(async () => {
  const admin = adminClient('postgres');
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH_DB}`);
  await admin.end();
  await pgAdmin(`
    CREATE TABLE shop_orders (id SERIAL PRIMARY KEY, region TEXT NOT NULL, total NUMERIC(10,2) NOT NULL);
    INSERT INTO shop_orders (region, total) VALUES ('East', 100), ('North', 50);
  `);

  await resetData();
  ws = await createWorkspace('Propagation Workspace');
  const admin2 = await createUser({ role: 'ROLE_ADMIN', workspace: ws });
  editor = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
  conn   = await createConnection({ workspace_id: ws.id, created_by: admin2.id,
                                    overrides: { database_name: SCRATCH_DB } });
});

afterAll(async () => {
  await closeAll();                                   // closes the user-DB pools first
  const admin = adminClient('postgres');
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
  await admin.end();
});

describe('data changes on the server', () => {
  let traceId;

  test('an INSERT is visible on the next question', async () => {
    const before = await ask(REVENUE_SQL);
    expect(before.body.status).toBe('EXECUTED');
    expect(asObject(before.body.result)).toEqual({ East: 100, North: 50 });

    await pgAdmin(`INSERT INTO shop_orders (region, total) VALUES ('West', 75), ('East', 25)`);

    const after = await ask(REVENUE_SQL);
    expect(asObject(after.body.result)).toEqual({ East: 125, North: 50, West: 75 });
    traceId = after.body.trace_id;
  });

  test('a pinned insight re-run by a Viewer sees UPDATE and DELETE immediately', async () => {
    await pgAdmin(`UPDATE shop_orders SET total = 80 WHERE region = 'North'`);
    await pgAdmin(`DELETE FROM shop_orders WHERE region = 'West'`);

    const res = await rerun(traceId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXECUTED');
    expect(asObject(res.body.result)).toEqual({ East: 125, North: 80 });
  });

  test('results are never cached: two re-runs around a change differ', async () => {
    const first = await rerun(traceId);
    await pgAdmin(`INSERT INTO shop_orders (region, total) VALUES ('South', 10)`);
    const second = await rerun(traceId);
    expect(asObject(second.body.result)).toEqual({ ...asObject(first.body.result), South: 10 });
  });
});

describe('schema changes on the server', () => {
  test('a new column is NOT in the cached schema (or sent to the AI) until a refresh', async () => {
    await pgAdmin(`ALTER TABLE shop_orders ADD COLUMN discount NUMERIC(10,2) NOT NULL DEFAULT 1`);

    expect(await cachedColumns('shop_orders')).not.toContain('discount');
    await ask(REVENUE_SQL);
    const sent = schemaSentToAI().tables.find(t => t.name === 'shop_orders').columns.map(c => c.name);
    expect(sent).not.toContain('discount');

    // The live query itself still works: the table is read at execution time
    const live = await ask(DISCOUNT_SQL, 'discount by region');
    expect(live.body.status).toBe('EXECUTED');
  });

  test('Refresh schema detects the change, then reports "No changes"', async () => {
    const refresh = () => request(app).post(`/api/connections/${conn.id}/refresh`).set(authHeader(editor));

    const first = await refresh();
    expect(first.status).toBe(200);
    expect(first.body.changed).toBe(true);
    expect(await cachedColumns('shop_orders')).toContain('discount');

    await ask(REVENUE_SQL);
    const sent = schemaSentToAI().tables.find(t => t.name === 'shop_orders').columns.map(c => c.name);
    expect(sent).toContain('discount');

    const second = await refresh();
    expect(second.body.changed).toBe(false);
    expect(second.body.message).toBe('No changes');
  });

  test('a new table appears only after a refresh', async () => {
    await pgAdmin(`CREATE TABLE refunds (id SERIAL PRIMARY KEY, amount NUMERIC(10,2))`);
    expect(await cachedColumns('refunds')).toBeUndefined();

    await request(app).post(`/api/connections/${conn.id}/refresh`).set(authHeader(editor));
    expect(await cachedColumns('refunds')).toEqual(['id', 'amount']);
  });

  test('a dropped column breaks a saved query with a "refresh the schema" hint', async () => {
    const asked = await ask(DISCOUNT_SQL, 'discount by region');
    expect(asked.body.status).toBe('EXECUTED');

    await pgAdmin(`ALTER TABLE shop_orders DROP COLUMN discount`);

    const res = await rerun(asked.body.trace_id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXEC_FAILED');
    expect(res.body.suggest_refresh).toBe(true);
    expect(res.body.message).toMatch(/schema may have changed/i);
  });
});
