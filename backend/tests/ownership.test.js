/**
 * Ownership (plan 1.3, gate G1): a user from workspace B gets 404 — never
 * 403, never data — on every workspace-A :connectionId route. Malformed ids
 * and soft-deleted connections are 404 too.
 */
jest.mock('../src/services/aiPipeline.service', () => ({
  callAIPipeline: jest.fn(async () => ({ status: 'APPROVED', sql_query: 'SELECT 1', reasoning_trace: [] })),
}));

const request = require('supertest');
const app     = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const { DatabaseConnection, SchemaCache } = require('../src/models');
const {
  DEMO, resetData, createWorkspace, createUser, authHeader,
  createConnectionWithFakeSchema, closeAll,
} = require('./helpers/fixtures');

let adminA, adminB, editorB, connA;

beforeAll(async () => {
  await resetData();
  const wsA = await createWorkspace('Workspace A');
  const wsB = await createWorkspace('Workspace B');
  adminA  = await createUser({ role: 'ROLE_ADMIN',  workspace: wsA });
  adminB  = await createUser({ role: 'ROLE_ADMIN',  workspace: wsB });
  editorB = await createUser({ role: 'ROLE_EDITOR', workspace: wsB });
  connA   = await createConnectionWithFakeSchema({ workspace_id: wsA.id, created_by: adminA.id });
});
afterAll(closeAll);

const editBody = () => ({
  connection_name: 'hijacked', host: DEMO.host, port: DEMO.port, database_name: DEMO.database,
  db_username: DEMO.superuser.user, db_password: DEMO.superuser.password,
});

// Every route that names a connection. id → { method, path, body }
const ROUTES = (id) => [
  ['GET',    `/api/connections/${id}/schema`,  undefined],
  ['POST',   `/api/connections/${id}/refresh`, undefined],
  ['PUT',    `/api/connections/${id}`,         editBody()],
  ['DELETE', `/api/connections/${id}`,         undefined],
  ['POST',   '/api/ask',                       { question: 'show orders', connection_id: id }],
];

const send = (user, method, path, body) => {
  let req = request(app)[method.toLowerCase()](path).set(authHeader(user));
  if (body) req = req.send(body);
  return req;
};

describe('cross-workspace access → 404', () => {
  test.each(ROUTES('__A__'))('workspace-B Admin: %s %s', async (method, rawPath, rawBody) => {
    const path = rawPath.replace('__A__', connA.id);
    const body = rawBody && JSON.parse(JSON.stringify(rawBody).replace('__A__', connA.id));
    const res  = await send(adminB, method, path, body);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(path === '/api/ask'
      ? { error: 'Connection not found', message: 'Connection not found' }
      : { error: 'Connection not found' });
  });

  test.each(ROUTES('__A__').filter(([m, p]) => !(m === 'PUT' || m === 'DELETE')))(
    'workspace-B Editor: %s %s', async (method, rawPath, rawBody) => {
      const path = rawPath.replace('__A__', connA.id);
      const body = rawBody && JSON.parse(JSON.stringify(rawBody).replace('__A__', connA.id));
      expect((await send(editorB, method, path, body)).status).toBe(404);
    });

  test('workspace A\'s connection is untouched and the AI service was never called', async () => {
    const row = await DatabaseConnection.findByPk(connA.id);
    expect(row).not.toBeNull();
    expect(row.connection_name).not.toBe('hijacked');
    expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
  });

  test('workspace B does not see workspace A\'s connection in its list', async () => {
    const res = await send(adminB, 'GET', '/api/connections');
    expect(res.status).toBe(200);
    expect(res.body.connections.map(c => c.id)).not.toContain(connA.id);
  });

  test('the owner (workspace A) still gets 200 on its schema', async () => {
    const res = await send(adminA, 'GET', `/api/connections/${connA.id}/schema`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      schema: expect.objectContaining({ tables: expect.any(Array) }),
      last_synced_at: expect.any(String),
      schema_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });
});

describe('malformed and unknown ids → 404 (not 500)', () => {
  test.each(ROUTES('not-a-uuid'))('%s %s', async (method, path, body) => {
    const res = await send(adminA, method, path, body);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(path === '/api/ask'
      ? { error: 'Connection not found', message: 'Connection not found' }
      : { error: 'Connection not found' });
  });

  test.each(ROUTES('00000000-0000-4000-8000-000000000000'))('random uuid: %s %s', async (method, path, body) => {
    expect((await send(adminA, method, path, body)).status).toBe(404);
  });
});

describe('soft delete', () => {
  let conn;

  beforeAll(async () => {
    conn = await createConnectionWithFakeSchema({ workspace_id: adminA.workspace_id, created_by: adminA.id });
    const res = await send(adminA, 'DELETE', `/api/connections/${conn.id}`);
    expect(res.status).toBe(200);
  });

  test('the row is kept with deleted_at set (FKs from audit events stay valid)', async () => {
    const row = await DatabaseConnection.findByPk(conn.id, { paranoid: false });
    expect(row).not.toBeNull();
    expect(row.deleted_at).toBeInstanceOf(Date);
    expect(await SchemaCache.count({ where: { connection_id: conn.id } })).toBe(1);
  });

  test('it is no longer listed', async () => {
    const res = await send(adminA, 'GET', '/api/connections');
    expect(res.body.connections.map(c => c.id)).not.toContain(conn.id);
    expect(res.body.connections.map(c => c.id)).toContain(connA.id);
  });

  test.each(ROUTES('__D__'))('every route now 404s: %s %s', async (method, rawPath, rawBody) => {
    const path = rawPath.replace('__D__', conn.id);
    const body = rawBody && JSON.parse(JSON.stringify(rawBody).replace('__D__', conn.id));
    expect((await send(adminA, method, path, body)).status).toBe(404);
  });
});
