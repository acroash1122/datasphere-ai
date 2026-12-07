/**
 * Saved Insights (plan 6.4, gate G6 back end): an Editor pins a chart of an
 * approved query, a Viewer lists it and re-runs it; Viewers cannot pin;
 * Editors delete only their own; other workspaces get 404; no rows stored.
 * The AI service is mocked.
 */
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));
jest.mock("../src/services/mongoConnection", () => ({
  ...jest.requireActual("../src/services/mongoConnection"),
  countMongoDocuments: jest.fn().mockResolvedValue(12),
}));

const request  = require('supertest');
const app      = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const { SavedInsight, AuditEvent } = require('../src/models');
const {
  resetData, createWorkspace, createUser, authHeader, createConnection, closeAll,
} = require('./helpers/fixtures');
const { approvedResponse, blockedResponse, seedApprovedTrace } = require('./helpers/pipeline');

const SQL = 'SELECT c.region, SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id ' +
            'GROUP BY c.region ORDER BY c.region LIMIT 1000';
const CHART = { type: 'bar', x: 0, y: [1] };

let ws, admin, editor, editor2, viewer, otherAdmin, otherEditor, conn, traceId, rows;

const as  = (user) => authHeader(user);
const pin = (user, body) => request(app).post('/api/insights').set(as(user)).send(body);

beforeAll(async () => {
  await resetData();
  ws      = await createWorkspace('Insights Workspace');
  admin   = await createUser({ role: 'ROLE_ADMIN',  workspace: ws });
  editor  = await createUser({ role: 'ROLE_EDITOR', workspace: ws, name: 'Erin Editor' });
  editor2 = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
  viewer  = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
  const other = await createWorkspace('Other Workspace');
  otherAdmin  = await createUser({ role: 'ROLE_ADMIN',  workspace: other });
  otherEditor = await createUser({ role: 'ROLE_EDITOR', workspace: other });
  conn = await createConnection({ workspace_id: ws.id, created_by: admin.id });

  aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse(SQL));
  const res = await request(app).post('/api/ask').set(as(editor))
    .send({ question: 'revenue by region', connection_id: conn.id });
  expect(res.body.status).toBe('EXECUTED');
  traceId = res.body.trace_id;
  rows    = res.body.result.rows;
});
afterAll(closeAll);

describe('pin → list → open (gate G6)', () => {
  let insight;

  test('an Editor pins a chart; question + connection come from the trace', async () => {
    const res = await pin(editor, { title: 'Revenue by region', trace_id: traceId,
      chart_config: { ...CHART, rows: [[1, 2]], color: 'red' }, connection_id: 'ignored', question: 'ignored' });
    expect(res.status).toBe(201);
    insight = res.body.insight;
    expect(insight).toEqual({
      id: expect.any(String), title: 'Revenue by region', trace_id: traceId, connection_id: conn.id,
      question: 'revenue by region', chart_config: CHART,                    // unknown keys dropped
      created_by: editor.id, created_by_name: 'Erin Editor', created_at: expect.any(String),
    });
  });

  test('no result rows are stored', async () => {
    const row = await SavedInsight.findByPk(insight.id, { raw: true });
    const json = JSON.stringify(row);
    for (const [, revenue] of rows) expect(json).not.toContain(String(revenue));
  });

  test('INSIGHT_SAVED is recorded on the query\'s trace', async () => {
    const ev = await AuditEvent.findOne({ where: { trace_id: traceId, event_type: 'INSIGHT_SAVED' } });
    expect(ev).toMatchObject({ user_id: editor.id, severity: 'INFO' });
    expect(ev.payload).toMatchObject({ insight_id: insight.id, chart_type: 'bar' });
  });

  test('a Viewer lists it and opens it', async () => {
    const list = await request(app).get('/api/insights').set(as(viewer));
    expect(list.status).toBe(200);
    expect(list.body.insights.map(i => i.id)).toContain(insight.id);
    const one = await request(app).get(`/api/insights/${insight.id}`).set(as(viewer));
    expect(one.status).toBe(200);
    expect(one.body.insight).toEqual(insight);
  });

  test('a Viewer re-runs it and gets fresh rows', async () => {
    const res = await request(app).post(`/api/queries/${insight.trace_id}/rerun`).set(as(viewer));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXECUTED');
    expect(res.body.result.rows).toEqual(rows);
    expect(res.body.question).toBe('revenue by region');
  });
});

describe('permissions and validation', () => {
  test('a Viewer cannot pin (403)', async () => {
    const res = await pin(viewer, { title: 'nope', trace_id: traceId, chart_config: CHART });
    expect(res.status).toBe(403);
  });

  test('a trace without an APPROVED query cannot be pinned (404)', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(blockedResponse('DELETE FROM orders'));
    const blocked = await request(app).post('/api/ask').set(as(editor))
      .send({ question: 'delete orders', connection_id: conn.id });
    expect((await pin(editor, { title: 'x', trace_id: blocked.body.trace_id, chart_config: CHART })).status).toBe(404);
    expect((await pin(editor, { title: 'x', trace_id: '00000000-0000-4000-8000-000000000000',
      chart_config: CHART })).status).toBe(404);
  });

  test.each([
    ['missing title',           { trace_id: 'T', chart_config: CHART }],
    ['bad trace id',            { title: 't', trace_id: 'nope', chart_config: CHART }],
    ['missing chart_config',    { title: 't', trace_id: 'T' }],
    ['unknown chart type',      { title: 't', trace_id: 'T', chart_config: { type: 'radar' } }],
    ['negative column index',   { title: 't', trace_id: 'T', chart_config: { type: 'bar', x: -1, y: [1] } }],
    ['non-integer y',           { title: 't', trace_id: 'T', chart_config: { type: 'line', x: 0, y: ['a'] } }],
    ['title too long',          { title: 'x'.repeat(256), trace_id: 'T', chart_config: CHART }],
  ])('422 on %s', async (_label, body) => {
    const res = await pin(editor, JSON.parse(JSON.stringify(body).replace('"T"', `"${traceId}"`)));
    expect(res.status).toBe(422);
  });

  test('all five chart types are accepted', async () => {
    for (const chart_config of [{ type: 'kpi', values: [1] }, { type: 'line', x: 0, y: [1, 2] },
      { type: 'pie', label: 0, value: 1 }, { type: 'table' }, { type: 'bar', x: 0, y: 1 }]) {
      expect((await pin(editor2, { title: chart_config.type, trace_id: traceId, chart_config })).status).toBe(201);
    }
  });
});

describe('other workspaces → 404', () => {
  let id;
  beforeAll(async () => {
    id = (await pin(editor, { title: 'private', trace_id: traceId, chart_config: CHART })).body.insight.id;
  });

  test('not listed, not readable, not deletable, trace not re-runnable or pinnable', async () => {
    const list = await request(app).get('/api/insights').set(as(otherAdmin));
    expect(list.body.insights).toEqual([]);
    expect((await request(app).get(`/api/insights/${id}`).set(as(otherAdmin))).status).toBe(404);
    expect((await request(app).delete(`/api/insights/${id}`).set(as(otherAdmin))).status).toBe(404);
    expect((await request(app).post(`/api/queries/${traceId}/rerun`).set(as(otherEditor))).status).toBe(404);
    expect((await pin(otherEditor, { title: 'steal', trace_id: traceId, chart_config: CHART })).status).toBe(404);
    expect(await SavedInsight.findByPk(id)).not.toBeNull();
  });

  test('malformed id → 404', async () => {
    expect((await request(app).get('/api/insights/not-a-uuid').set(as(viewer))).status).toBe(404);
  });
});

describe('delete', () => {
  const mine = async (user) => (await pin(user, { title: 'mine', trace_id: traceId, chart_config: CHART })).body.insight.id;

  test('an Editor cannot delete someone else\'s insight (403)', async () => {
    const id = await mine(editor);
    const res = await request(app).delete(`/api/insights/${id}`).set(as(editor2));
    expect(res.status).toBe(403);
    expect(await SavedInsight.findByPk(id)).not.toBeNull();
  });

  test('an Editor deletes their own; INSIGHT_DELETED is recorded', async () => {
    const id = await mine(editor2);
    expect((await request(app).delete(`/api/insights/${id}`).set(as(editor2))).status).toBe(200);
    expect(await SavedInsight.findByPk(id)).toBeNull();
    const ev = await AuditEvent.findOne({ where: { event_type: 'INSIGHT_DELETED', user_id: editor2.id } });
    expect(ev.payload).toMatchObject({ insight_id: id });
  });

  test('an Admin deletes anyone\'s', async () => {
    const id = await mine(editor);
    expect((await request(app).delete(`/api/insights/${id}`).set(as(admin))).status).toBe(200);
  });

  test('a Viewer cannot delete (403)', async () => {
    const id = await mine(editor);
    expect((await request(app).delete(`/api/insights/${id}`).set(as(viewer))).status).toBe(403);
  });

  test('deleting the Editor who pinned keeps the insight for the Viewers', async () => {
    const leaver = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
    const trace  = await seedApprovedTrace({ workspaceId: ws.id, userId: leaver.id, connectionId: conn.id, sql: 'SELECT 1' });
    const id = (await pin(leaver, { title: 'legacy', trace_id: trace, chart_config: { type: 'table' } })).body.insight.id;
    expect((await request(app).delete(`/api/users/${leaver.id}`).set(as(admin))).status).toBe(200);
    const res = await request(app).get(`/api/insights/${id}`).set(as(viewer));
    expect(res.status).toBe(200);
    expect(res.body.insight).toMatchObject({ created_by: null, created_by_name: null, question: 'seeded question' });
  });
});

test('a saved MongoDB chart reruns its recorded plan on the dashboard connection', async () => {
  const { SchemaCache } = require('../src/models');
  const mongo = await createConnection({
    workspace_id: ws.id, created_by: editor.id, withSchema: false,
    overrides: { db_type: 'mongodb' },
  });
  const schema = await SchemaCache.create({
    connection_id: mongo.id, schema_json: { collections: [{ name: 'orders', fields: [] }] },
    schema_hash: 'mongo-test',
  });
  const ask = await request(app).post('/api/ask').set(as(editor))
    .send({ question: 'How many orders are there?', connection_id: mongo.id });
  expect(ask.body).toMatchObject({ status: 'EXECUTED', result: { rows: [[12]] } });
  const pinned = await pin(editor, { title: 'Mongo orders', trace_id: ask.body.trace_id, chart_config: { type: 'kpi' } });
  expect(pinned.status).toBe(201);
  const board = await request(app).post('/api/dashboards').set(as(editor))
    .send({ name: 'Mongo orders', connection_id: mongo.id });
  expect(board.status).toBe(201);
  const added = await request(app).post('/api/dashboards/' + board.body.dashboard.id + '/charts')
    .set(as(editor)).send({ insight_id: pinned.body.insight.id });
  expect(added.status).toBe(200);
  const rerun = () => request(app).post('/api/queries/' + ask.body.trace_id + '/rerun')
    .set(as(viewer)).send({ query: { collection: 'ignored' } });
  expect((await rerun()).body).toMatchObject({ status: 'EXECUTED', result: { rows: [[12]] } });
  expect(require('../src/services/mongoConnection').countMongoDocuments.mock.calls.at(-1)[1]).toBe('orders');
  await schema.update({ schema_json: { collections: [] } });
  expect((await rerun()).body).toMatchObject({ status: 'EXEC_FAILED', suggest_refresh: true });
});
