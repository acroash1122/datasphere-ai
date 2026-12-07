const request = require('supertest');
const app = require('../src/app');
const { resetData, closeAll, createUser, createConnection, authHeader } = require('./helpers/fixtures');

beforeAll(resetData);
afterAll(closeAll);

const base = '/api/dashboards';
const makeConnection = user => createConnection({ workspace_id: user.workspace_id, created_by: user.id, withSchema: false });

test('Analyst creates a named dashboard that its workspace Viewer can reopen', async () => {
  const analyst = await createUser({ role: 'ROLE_EDITOR' });
  const viewer = await createUser({ role: 'ROLE_VIEWER', workspace: { id: analyst.workspace_id } });
  const outsider = await createUser();
  const connection = await makeConnection(analyst);
  const create = (user, name, id = connection.id) =>
    request(app).post(base).set(authHeader(user)).send({ name, connection_id: id });

  expect((await create(viewer, 'Revenue')).status).toBe(403);
  expect((await create(outsider, 'Revenue')).status).toBe(404);
  expect((await create(analyst, '   ')).status).toBe(422);
  const created = await create(analyst, '  Revenue  ');
  expect(created.status).toBe(201);
  const { dashboard } = created.body;
  expect(dashboard).toMatchObject({ name: 'Revenue', connection_id: connection.id, connection: { name: connection.connection_name } });
  expect((await create(analyst, 'revenue')).status).toBe(409);

  const list = await request(app).get(base).set(authHeader(viewer));
  expect(list.body.dashboards).toEqual([dashboard]);
  const open = await request(app).get(`${base}/${dashboard.id}`).set(authHeader(viewer));
  expect(open.body.dashboard).toEqual({ ...dashboard, can_edit: false, charts: [] });
  expect((await request(app).get(base).set(authHeader(outsider))).body.dashboards).toEqual([]);
  expect((await request(app).get(`${base}/${dashboard.id}`).set(authHeader(outsider))).status).toBe(404);

  await connection.destroy();
  const afterDelete = await request(app).get(`${base}/${dashboard.id}`).set(authHeader(viewer));
  expect(afterDelete.body.dashboard).toMatchObject({ connection_id: connection.id, connection: null });
});

test('only the owner or Admin can attach a saved chart from the bound connection', async () => {
  const { SavedInsight } = require('../src/models');
  const { randomUUID } = require('node:crypto');
  const owner = await createUser({ role: 'ROLE_EDITOR' });
  const peer = await createUser({ role: 'ROLE_EDITOR', workspace: { id: owner.workspace_id } });
  const viewer = await createUser({ role: 'ROLE_VIEWER', workspace: { id: owner.workspace_id } });
  const source = await makeConnection(owner);
  const other = await makeConnection(owner);
  const board = (await request(app).post(base).set(authHeader(owner))
    .send({ name: 'Overview', connection_id: source.id })).body.dashboard;
  const makeInsight = connection => SavedInsight.create({
    workspace_id: owner.workspace_id, connection_id: connection.id, created_by: owner.id,
    title: 'KPI', trace_id: randomUUID(), chart_config: { type: 'kpi' },
  });
  const [matching, foreign] = await Promise.all([makeInsight(source), makeInsight(other)]);
  const add = (user, insight) => request(app).post(`${base}/${board.id}/charts`).set(authHeader(user)).send({ insight_id: insight.id });
  expect((await add(viewer, matching)).status).toBe(403);
  expect((await add(peer, matching)).status).toBe(403);
  expect((await add(owner, foreign)).status).toBe(404);
  expect((await add(owner, matching)).status).toBe(200);
  expect((await add(owner, matching)).body.charts).toHaveLength(1);
  const reopened = await request(app).get(`${base}/${board.id}`).set(authHeader(viewer));
  expect(reopened.body.dashboard.charts).toEqual([expect.objectContaining({ id: matching.id, title: 'KPI' })]);
  const second = await makeInsight(source);
  await add(owner, second);
  const layout = [{ id: second.id, width: 2 }, { id: matching.id, width: 1 }];
  const save = (user, entries) => request(app).put(`${base}/${board.id}/layout`)
    .set(authHeader(user)).send({ layout: entries });
  expect((await save(viewer, layout)).status).toBe(403);
  expect((await save(peer, layout)).status).toBe(403);
  expect((await save(owner, [{ ...layout[0], width: 9 }, layout[1]])).status).toBe(422);
  expect((await save(owner, [layout[0]])).status).toBe(409);
  expect((await save(owner, layout)).status).toBe(200);
  const persisted = await request(app).get(`${base}/${board.id}`).set(authHeader(viewer));
  expect(persisted.body.dashboard.charts.map(({ id, width }) => ({ id, width }))).toEqual(layout);

  const remove = (user, insight) => request(app).delete(`${base}/${board.id}/charts/${insight.id}`).set(authHeader(user));
  expect((await remove(viewer, matching)).status).toBe(403);
  expect((await remove(peer, matching)).status).toBe(403);
  expect((await remove(owner, matching)).body.charts).toEqual([
    expect.objectContaining({ id: second.id, width: 2 }),
  ]);
  expect((await remove(owner, matching)).status).toBe(200);
  expect(await SavedInsight.findByPk(matching.id)).not.toBeNull();
  expect((await add(owner, matching)).body.charts).toHaveLength(2);

});
