/**
 * RBAC: the full role matrix (API_CONTRACT.md §1) over every endpoint that
 * exists now — role × endpoint → expected status (incl. ask / rerun / insights /
 * audit) — plus unit tests of
 * requirePermission() and the permission table itself.
 */
jest.mock('../src/services/aiPipeline.service', () => ({
  callAIPipeline: jest.fn(async () => ({
    status: 'APPROVED', sql_query: 'SELECT 1 LIMIT 1000', reasoning_trace: ['mocked'], intent: { intent: 'LOOKUP' },
  })),
}));

const request = require('supertest');
const app     = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const { PERMISSIONS, hasPermission, permissionsFor } = require('../src/config/permissions');
const { requirePermission, allowRoles } = require('../src/middleware/rbac.middleware');
const {
  DEMO, unique, resetData, createWorkspace, createUser, authHeader, createConnection, closeAll,
} = require('./helpers/fixtures');
const { seedApprovedTrace } = require('./helpers/pipeline');
const { SavedInsight, AuditEvent, Role } = require('../src/models');

let ws;
const actors = {};        // role → user
let sharedConn;           // connection with a real cached schema (read-only routes)

beforeAll(async () => {
  await resetData();
  ws = await createWorkspace('RBAC Workspace');
  for (const role of ['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER']) {
    actors[role] = await createUser({ role, workspace: ws });
  }
  sharedConn = await createConnection({ workspace_id: ws.id, created_by: actors.ROLE_ADMIN.id });
});
afterAll(closeAll);

// ── Endpoint catalogue ───────────────────────────────────────────────────────
// setup() returns { path, body } for one request inside the RBAC workspace.
const newTarget = async () => (await createUser({ role: 'ROLE_VIEWER', workspace: ws })).id;
const newConn   = async () => (await createConnection({
  workspace_id: ws.id, created_by: actors.ROLE_ADMIN.id, withSchema: false,
})).id;
// An approved trace + a pinned insight owned by `role` (for rerun / insight routes)
const newTrace  = () => seedApprovedTrace({
  workspaceId: ws.id, userId: actors.ROLE_ADMIN.id, connectionId: sharedConn.id, sql: 'SELECT 1 AS one LIMIT 1000',
});
const newInsight = async (role) => (await SavedInsight.create({
  workspace_id: ws.id, created_by: actors[role].id, connection_id: sharedConn.id, title: unique('insight'),
  trace_id: await newTrace(), question: 'q', chart_config: { type: 'table' },
})).id;
// An approved trace that is pinned (Viewers may re-run pinned traces only)
const newPinnedTrace = async () => (await SavedInsight.findByPk(await newInsight('ROLE_EDITOR'))).trace_id;
const demoBody  = () => ({
  connection_name: unique('rbac'), host: DEMO.host, port: DEMO.port, database_name: DEMO.database,
  db_username: DEMO.superuser.user, db_password: DEMO.superuser.password, ssl: false,
});

const ENDPOINTS = {
  'GET /api/users':                     { method: 'get',    setup: async () => ({ path: '/api/users' }) },
  'GET /api/users/roles':               { method: 'get',    setup: async () => ({ path: '/api/users/roles' }) },
  'POST /api/users':                    { method: 'post',   setup: async () => ({ path: '/api/users',
    body: { name: 'New', email: `${unique('new')}@example.com`, password: 'longenough1', role: 'ROLE_VIEWER' } }) },
  'PATCH /api/users/:id/role':          { method: 'patch',  setup: async () => ({
    path: `/api/users/${await newTarget()}/role`, body: { role: 'ROLE_EDITOR' } }) },
  'PATCH /api/users/:id/status':        { method: 'patch',  setup: async () => ({
    path: `/api/users/${await newTarget()}/status`, body: { status: 'SUSPENDED' } }) },
  'DELETE /api/users/:id':              { method: 'delete', setup: async () => ({ path: `/api/users/${await newTarget()}` }) },
  'GET /api/connections':               { method: 'get',    setup: async () => ({ path: '/api/connections' }) },
  'POST /api/connections':              { method: 'post',   setup: async () => ({ path: '/api/connections', body: demoBody() }) },
  'PUT /api/connections/:id':           { method: 'put',    setup: async () => ({
    path: `/api/connections/${await newConn()}`, body: { ...demoBody(), db_password: undefined } }) },
  'DELETE /api/connections/:id':        { method: 'delete', setup: async () => ({ path: `/api/connections/${await newConn()}` }) },
  'GET /api/connections/:id/schema':    { method: 'get',    setup: async () => ({ path: `/api/connections/${sharedConn.id}/schema` }) },
  'POST /api/connections/:id/refresh':  { method: 'post',   setup: async () => ({ path: `/api/connections/${sharedConn.id}/refresh` }) },
  'POST /api/ask':                      { method: 'post',   setup: async () => ({ path: '/api/ask',
    body: { question: 'how many orders?', connection_id: sharedConn.id } }) },
  'POST /api/queries/:traceId/rerun':   { method: 'post',   setup: async () => ({
    path: `/api/queries/${await newPinnedTrace()}/rerun` }) },
  'GET /api/insights':                  { method: 'get',    setup: async () => ({ path: '/api/insights' }) },
  'GET /api/insights/:id':              { method: 'get',    setup: async () => ({
    path: `/api/insights/${await newInsight('ROLE_ADMIN')}` }) },
  'POST /api/insights':                 { method: 'post',   setup: async () => ({ path: '/api/insights',
    body: { title: 'Pinned', trace_id: await newTrace(), chart_config: { type: 'table' } } }) },
  // each role deletes an insight it pinned itself (Admin/Editor); Viewer's is 403 before ownership
  'DELETE /api/insights/:id':           { method: 'delete', setup: async (role) => ({
    path: `/api/insights/${await newInsight(role)}` }) },
  'GET /api/audit':                     { method: 'get',    setup: async () => ({ path: '/api/audit' }) },
  'GET /api/audit/trace/:traceId':      { method: 'get',    setup: async () => ({
    path: `/api/audit/trace/${await newTrace()}` }) },
  'GET /api/audit/export.csv':          { method: 'get',    setup: async () => ({ path: '/api/audit/export.csv' }) },
};

// Expected status per role: [Admin, Editor, Viewer]
const MATRIX = {
  'GET /api/users':                    [200, 403, 403],
  'GET /api/users/roles':              [200, 403, 403],
  'POST /api/users':                   [201, 403, 403],
  'PATCH /api/users/:id/role':         [200, 403, 403],
  'PATCH /api/users/:id/status':       [200, 403, 403],
  'DELETE /api/users/:id':             [200, 403, 403],
  'GET /api/connections':              [200, 200, 200],
  'POST /api/connections':             [201, 403, 403],
  'PUT /api/connections/:id':          [200, 403, 403],
  'DELETE /api/connections/:id':       [200, 403, 403],
  'GET /api/connections/:id/schema':   [200, 200, 200],
  'POST /api/connections/:id/refresh': [200, 200, 403],
  'POST /api/ask':                     [200, 200, 403],
  'POST /api/queries/:traceId/rerun':  [200, 200, 200],
  'GET /api/insights':                 [200, 200, 200],
  'GET /api/insights/:id':             [200, 200, 200],
  'POST /api/insights':                [201, 201, 403],
  'DELETE /api/insights/:id':          [200, 200, 403],
  'GET /api/audit':                    [200, 403, 403],
  'GET /api/audit/trace/:traceId':     [200, 403, 403],
  'GET /api/audit/export.csv':         [200, 403, 403],
};

const ROLE_ORDER = ['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'];
const CASES = Object.entries(MATRIX).flatMap(([endpoint, statuses]) =>
  ROLE_ORDER.map((role, i) => [role, endpoint, statuses[i]]));

describe('role matrix (role × endpoint → status)', () => {
  test.each(CASES)('%s  %s  → %i', async (role, endpoint, expected) => {
    const { method, setup } = ENDPOINTS[endpoint];
    const { path, body }    = await setup(role);
    let req = request(app)[method](path).set(authHeader(actors[role]));
    if (body) req = req.send(body);
    const res = await req;
    expect({ status: res.status, error: res.body.error }).toMatchObject({ status: expected });
    if (expected === 403) expect(res.body.error).toMatch(/Access denied/);
  });

  test('rerun of an approved but UNPINNED trace: Admin / Editor 200, Viewer 404', async () => {
    const statuses = [];
    for (const role of ROLE_ORDER) {
      const res = await request(app).post(`/api/queries/${await newTrace()}/rerun`).set(authHeader(actors[role]));
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 404]);
  });

  test('the interim POST /api/query/run is gone (replaced by /api/ask)', async () => {
    const res = await request(app).post('/api/query/run').set(authHeader(actors.ROLE_ADMIN))
      .send({ user_prompt: 'how many orders?', connection_id: sharedConn.id });
    expect(res.status).toBe(404);
  });

  test('/api/ask sends the question to the (mocked) AI service with its trace id', async () => {
    aiPipeline.callAIPipeline.mockClear();
    const res = await request(app).post('/api/ask').set(authHeader(actors.ROLE_EDITOR))
      .send({ question: 'how many orders?', connection_id: sharedConn.id });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXECUTED');
    expect(await AuditEvent.count({ where: { trace_id: res.body.trace_id } })).toBeGreaterThanOrEqual(3);
    expect(res.body.trace_id).toMatch(/^[0-9a-f-]{36}$/);
    const [prompt, schema, connId, opts] = aiPipeline.callAIPipeline.mock.calls[0];
    expect(prompt).toBe('how many orders?');
    expect(schema.tables.map(t => t.name)).toEqual(expect.arrayContaining(['orders', 'customers']));
    expect(connId).toBe(sharedConn.id);
    expect(opts.traceId).toBe(res.body.trace_id);
  });

  test('gate 1.1: an Editor and a Viewer see the connection their Admin created', async () => {
    for (const role of ['ROLE_EDITOR', 'ROLE_VIEWER']) {
      const res = await request(app).get('/api/connections').set(authHeader(actors[role]));
      expect(res.status).toBe(200);
      expect(res.body.connections.map(c => c.id)).toContain(sharedConn.id);
    }
  });

  test('connection list never exposes passwords', async () => {
    const res = await request(app).get('/api/connections').set(authHeader(actors.ROLE_ADMIN));
    const json = JSON.stringify(res.body);
    expect(json).not.toMatch(/encrypted_password|encrypted_uri|db_password/);
    const row = res.body.connections.find(c => c.id === sharedConn.id);
    expect(Object.keys(row).sort()).toEqual(['connection_name', 'created_at', 'database_name', 'db_type',
      'db_username', 'host', 'id', 'last_synced_at', 'port', 'privilege_warning', 'ssl', 'status']);
    expect(row).toMatchObject({ db_type: 'postgresql', ssl: false, status: 'CONNECTED' });
    expect(row.last_synced_at).toEqual(expect.any(String));
  });
});

describe('workspace-scoped user management', () => {
  test('an Admin only lists users of their own workspace', async () => {
    const other = await createUser({ role: 'ROLE_EDITOR' });   // different workspace
    const res = await request(app).get('/api/users').set(authHeader(actors.ROLE_ADMIN));
    const ids = res.body.users.map(u => u.id);
    expect(ids).toContain(actors.ROLE_EDITOR.id);
    expect(ids).not.toContain(other.id);
  });

  test('a created user joins the Admin\'s workspace', async () => {
    const email = `${unique('joined')}@example.com`;
    const res = await request(app).post('/api/users').set(authHeader(actors.ROLE_ADMIN))
      .send({ name: 'Joined', email, password: 'longenough1', role: 'ROLE_EDITOR' });
    expect(res.status).toBe(201);
    const { User } = require('../src/models');
    expect((await User.findByPk(res.body.user.id)).workspace_id).toBe(ws.id);
  });

  test.each([
    ['patch', '/role',   { role: 'ROLE_ADMIN' }],
    ['patch', '/status', { status: 'SUSPENDED' }],
    ['delete', '',       undefined],
  ])('%s a user in another workspace → 404', async (method, suffix, body) => {
    const other = await createUser({ role: 'ROLE_VIEWER' });
    let req = request(app)[method](`/api/users/${other.id}${suffix}`).set(authHeader(actors.ROLE_ADMIN));
    if (body) req = req.send(body);
    expect((await req).status).toBe(404);
    await other.reload();
    expect(other.status).toBe('ACTIVE');
  });

  test('malformed user id → 404 (not 500)', async () => {
    const res = await request(app).delete('/api/users/not-a-uuid').set(authHeader(actors.ROLE_ADMIN));
    expect(res.status).toBe(404);
  });

  test('admins cannot change their own role, status or delete themselves', async () => {
    const admin = actors.ROLE_ADMIN;
    const h = authHeader(admin);
    expect((await request(app).patch(`/api/users/${admin.id}/role`).set(h).send({ role: 'ROLE_VIEWER' })).status).toBe(400);
    expect((await request(app).patch(`/api/users/${admin.id}/status`).set(h).send({ status: 'SUSPENDED' })).status).toBe(400);
    expect((await request(app).delete(`/api/users/${admin.id}`).set(h)).status).toBe(400);
  });

  test('the self-guard cannot be bypassed with an upper-case copy of the own id', async () => {
    const admin = actors.ROLE_ADMIN;
    const h  = authHeader(admin);
    const up = admin.id.toUpperCase();
    expect(up).not.toBe(admin.id);
    const role = await request(app).patch(`/api/users/${up}/role`).set(h).send({ role: 'ROLE_VIEWER' });
    expect(role.status).toBe(400);
    const status = await request(app).patch(`/api/users/${up}/status`).set(h).send({ status: 'SUSPENDED' });
    expect(status.status).toBe(400);
    expect((await request(app).delete(`/api/users/${up}`).set(h)).status).toBe(400);
    await admin.reload({ include: [{ model: Role, as: 'Role' }] });
    expect(admin.Role.role_name).toBe('ROLE_ADMIN');
    expect(admin.status).toBe('ACTIVE');
    // other users still work with an upper-case id; malformed ids stay 404
    const target = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
    expect((await request(app).patch(`/api/users/${target.id.toUpperCase()}/role`).set(h)
      .send({ role: 'ROLE_EDITOR' })).status).toBe(200);
    expect((await request(app).patch('/api/users/NOT-A-UUID/role').set(h).send({ role: 'ROLE_EDITOR' })).status).toBe(404);
  });

  test('a second Admin can be demoted while another Admin remains', async () => {
    const second = await createUser({ role: 'ROLE_ADMIN', workspace: ws });
    const res = await request(app).patch(`/api/users/${second.id}/role`)
      .set(authHeader(actors.ROLE_ADMIN)).send({ role: 'ROLE_EDITOR' });
    expect(res.status).toBe(200);
  });

  test('isLastActiveAdmin guards the last active Admin of a workspace', async () => {
    const { isLastActiveAdmin } = require('../src/controllers/user.controller');
    const { User, Role } = require('../src/models');
    const solo = await createUser({ role: 'ROLE_ADMIN' });   // alone in a new workspace
    const load = id => User.findByPk(id, { include: [{ model: Role, as: 'Role' }] });
    expect(await isLastActiveAdmin(await load(solo.id))).toBe(true);
    const peer = await createUser({ role: 'ROLE_ADMIN', workspace: { id: solo.workspace_id } });
    expect(await isLastActiveAdmin(await load(solo.id))).toBe(false);
    await peer.update({ status: 'SUSPENDED' });               // a suspended admin does not count
    expect(await isLastActiveAdmin(await load(solo.id))).toBe(true);
    const editor = await createUser({ role: 'ROLE_EDITOR', workspace: { id: solo.workspace_id } });
    expect(await isLastActiveAdmin(await load(editor.id))).toBe(false);
  });

  test('deleting a user who created a connection keeps the connection', async () => {
    const creator = await createUser({ role: 'ROLE_ADMIN', workspace: ws });
    const conn = await createConnection({ workspace_id: ws.id, created_by: creator.id, withSchema: false });
    const res = await request(app).delete(`/api/users/${creator.id}`).set(authHeader(actors.ROLE_ADMIN));
    expect(res.status).toBe(200);
    await conn.reload();
    expect(conn.created_by).toBeNull();
  });
});

// ── Pure unit tests ──────────────────────────────────────────────────────────
describe('requirePermission() (unit)', () => {
  const run = (mw, user) => {
    const res = { statusCode: null, body: null,
      status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const next = jest.fn();
    mw({ user }, res, next);
    return { res, next };
  };

  const UNIT = Object.entries(PERMISSIONS).flatMap(([perm, roles]) =>
    ROLE_ORDER.map(role => [perm, role, roles.includes(role)]));

  test.each(UNIT)('%s for %s → allowed=%s', (perm, role, allowed) => {
    const { res, next } = run(requirePermission(perm), { id: 'u', role });
    if (allowed) {
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBeNull();
    } else {
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(perm);
    }
  });

  test('no req.user → 403', () => {
    const { res, next } = run(requirePermission('connections:view'), undefined);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  test('unknown role → 403', () => {
    const { res } = run(requirePermission('connections:view'), { role: 'ROLE_ROOT' });
    expect(res.statusCode).toBe(403);
  });

  test('unknown permission key throws at definition time', () => {
    expect(() => requirePermission('connections:destroy-everything')).toThrow(/Unknown permission/);
  });

  test('the matrix matches API_CONTRACT.md §1 exactly', () => {
    expect(permissionsFor('ROLE_ADMIN').sort()).toEqual(Object.keys(PERMISSIONS).sort());
    expect(permissionsFor('ROLE_EDITOR').sort()).toEqual(
      ['connections:view', 'insights:pin', 'insights:view', 'query:ask', 'schema:refresh']);
    expect(permissionsFor('ROLE_VIEWER').sort()).toEqual(['connections:view', 'insights:view']);
    expect(hasPermission('ROLE_EDITOR', 'audit:view')).toBe(false);
  });

  test('legacy allowRoles() still works', () => {
    expect(run(allowRoles(['ROLE_ADMIN']), { role: 'ROLE_ADMIN' }).next).toHaveBeenCalled();
    expect(run(allowRoles(['ROLE_ADMIN']), { role: 'ROLE_VIEWER' }).res.statusCode).toBe(403);
  });
});
