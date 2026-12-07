jest.mock('../src/models', () => ({
  User: { findByPk: jest.fn() }, Role: {},
  DatabaseConnection: { findOne: jest.fn() }, SchemaCache: { findOne: jest.fn() },
}));
jest.mock('../src/models/SchemaCache', () => ({}));
jest.mock('../src/config/logger', () => ({ warn: jest.fn() }));
jest.mock('../src/controllers/connection.controller', () => Object.fromEntries(
  ['getConnections', 'createConnection', 'updateConnection', 'deleteConnection', 'getSchema', 'refreshSchema']
    .map(k => [k, jest.fn((_req, res) => res.sendStatus(200))]),
));
jest.mock('../src/services/aiPipeline.service', () => ({ getRecommendations: jest.fn() }));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pg = require('pg');
const models = require('../src/models');
const ai = require('../src/services/aiPipeline.service');
const service = require('../src/services/recommendation.service');
const logger = require('../src/config/logger');
const app = express();
app.use(express.json());
app.use('/api/connections', require('../src/routes/connection.routes'));
app.use((err, _req, res, _next) => res.status(500).json({ error: 'Internal server error.' }));

let user, conn, schema, token;
const payload = body => ({ generation_version: service.VERSION, source: 'template', recommendations: body.tables.length ? [{
  id: '1234567890abcdef', category: 'overview', question: `How many records are in ${body.tables[0].name}?`,
  references: [{ table: body.tables[0].name, columns: [] }],
}] : [] });
const get = (id = conn.id, auth = token) => {
  const req = request(app).get(`/api/connections/${id}/recommendations`);
  return auth ? req.set('Authorization', `Bearer ${auth}`) : req;
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.JWT_SECRET = 'recommendation-unit-test-secret';
  user = { id: 'user-a', workspace_id: 'workspace-a', status: 'ACTIVE', auth_version: 0, Role: { role_name: 'ROLE_EDITOR' } };
  conn = { id: crypto.randomUUID(), workspace_id: user.workspace_id, db_type: 'postgresql', status: 'CONNECTED', encrypted_password: 'never-send' };
  schema = { tables: [{ name: 'instruments', row_count: 50, columns: [{ name: 'id', type: 'integer', is_primary_key: true }] }], extracted_at: 'old' };
  token = jwt.sign({ user_id: user.id, role: 'ROLE_ADMIN', workspaceId: 'ignored-jwt-workspace' }, process.env.JWT_SECRET);
  models.User.findByPk.mockImplementation(async id => id === user.id ? user : null);
  models.DatabaseConnection.findOne.mockImplementation(async ({ where }) => where.id === conn.id && where.workspace_id === conn.workspace_id ? conn : null);
  models.SchemaCache.findOne.mockImplementation(async ({ where }) => where.connection_id === conn.id ? { schema_json: schema } : null);
  ai.getRecommendations.mockImplementation(async body => payload(body));
});

test.each(['ROLE_ADMIN', 'ROLE_EDITOR'])('authorized %s receives connection-specific metadata only', async role => {
  user.Role.role_name = role;
  const connect = jest.spyOn(pg.Client.prototype, 'connect');
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.body.connection_id).toBe(conn.id);
  expect(response.headers['cache-control']).toBe('no-store');
  const sent = JSON.stringify(ai.getRecommendations.mock.calls[0][0]);
  expect(sent).not.toMatch(/never-send|row_count|extracted_at|workspace/);
  expect(sent).toContain('instruments');
  expect(connect).not.toHaveBeenCalled(); connect.mockRestore();
});

test('live auth rejects absent/invalid tokens, suspended users and viewers', async () => {
  expect((await get(conn.id, null)).status).toBe(401);
  expect((await get(conn.id, 'invalid')).status).toBe(401);
  user.status = 'SUSPENDED'; expect((await get()).status).toBe(403);
  user.status = 'ACTIVE'; user.Role.role_name = 'ROLE_VIEWER'; expect((await get()).status).toBe(403);
  expect(ai.getRecommendations).not.toHaveBeenCalled();
});

test('foreign workspace, malformed and nonexistent IDs all return 404', async () => {
  expect((await get('bad-id')).status).toBe(404);
  expect((await get(crypto.randomUUID())).status).toBe(404);
  user.workspace_id = 'workspace-b';
  expect((await get()).body).toEqual({ error: 'Connection not found' });
  expect(ai.getRecommendations).not.toHaveBeenCalled();
});

test('query/body schema injection is ignored', async () => {
  const response = await request(app).get(`/api/connections/${conn.id}/recommendations?schema_json=attacker&connection_id=other`)
    .set('Authorization', `Bearer ${token}`).send({ tables: [{ name: 'attacker' }] });
  expect(response.status).toBe(200);
  expect(JSON.stringify(ai.getRecommendations.mock.calls)).not.toContain('attacker');
});

test('cache reuse survives row estimates, sync timestamp and unchanged reconnection', async () => {
  expect((await get()).status).toBe(200);
  schema.tables[0].row_count = 999; schema.extracted_at = 'new';
  expect((await get()).status).toBe(200);
  expect(ai.getRecommendations).toHaveBeenCalledTimes(1);
  // Authorization still runs on a warm cache.
  user.workspace_id = 'foreign'; expect((await get()).status).toBe(404);
});

test('schema and authorization context changes invalidate the cache', async () => {
  await get();
  schema.tables[0].columns.push({ name: 'zone', type: 'text' }); await get();
  user.Role.role_name = 'ROLE_ADMIN'; await get();
  expect(ai.getRecommendations).toHaveBeenCalledTimes(3);
});

test('identical concurrent calls coalesce and separate connections do not share', async () => {
  let finish;
  ai.getRecommendations.mockImplementation(body => new Promise(resolve => { finish = () => resolve(payload(body)); }));
  const first = service.getRecommendations({ workspaceId: 'a', role: 'ROLE_ADMIN' }, conn, schema);
  const second = service.getRecommendations({ workspaceId: 'a', role: 'ROLE_ADMIN' }, conn, schema);
  expect(ai.getRecommendations).toHaveBeenCalledTimes(1);
  finish(); await Promise.all([first, second]);
  ai.getRecommendations.mockImplementation(async body => payload(body));
  await service.getRecommendations({ workspaceId: 'b', role: 'ROLE_ADMIN' }, conn, schema);
  await service.getRecommendations({ workspaceId: 'a', role: 'ROLE_ADMIN' }, { ...conn, id: crypto.randomUUID() }, schema);
  expect(ai.getRecommendations).toHaveBeenCalledTimes(3);
});

test('TTL expires without another model call inside TTL', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000000);
  await get(); now.mockReturnValue(1000001); await get();
  now.mockReturnValue(2000000); await get();
  expect(ai.getRecommendations).toHaveBeenCalledTimes(2); now.mockRestore();
});

test.each([null, { recommendations: 'bad' }, { ...payload({ tables: [] }), recommendations: [{ id: 'bad' }] }])('malformed AI output returns safe retriable failure', async output => {
  ai.getRecommendations.mockResolvedValue(output);
  const failure = await get();
  expect(failure.status).toBe(502);
  expect(failure.body.code).toBe('AI_RECOMMENDATIONS_RESPONSE_INVALID');
  ai.getRecommendations.mockImplementation(async body => payload(body));
  expect((await get()).status).toBe(200);
});

test('provider transport failure does not leak secrets or poison retry', async () => {
  ai.getRecommendations.mockRejectedValue(new Error('postgres://password/internal'));
  const response = await get();
  expect(response.status).toBe(503); expect(response.text).not.toMatch(/password|postgres|internal/);
  ai.getRecommendations.mockImplementation(async body => payload(body));
  expect((await get()).status).toBe(200);
});

test('missing schema, unavailable connection, system database and empty schema', async () => {
  models.SchemaCache.findOne.mockResolvedValueOnce(null); expect((await get()).status).toBe(409);
  conn.status = 'ERROR'; expect((await get()).status).toBe(409); conn.status = 'CONNECTED';
  schema.tables = ['SequelizeMeta', 'audit_events', 'database_connections'].map(name => ({ name, columns: [] }));
  expect((await get()).status).toBe(400);
  schema.tables = []; const response = await get();
  expect(response.status).toBe(200); expect(response.body.recommendations).toEqual([]);
});

test('switching through a protected connection preserves the guard and recovers on the original source', async () => {
  const a = { ...conn };
  const aSchema = structuredClone(schema);
  const blocked = { ...conn, id: crypto.randomUUID() };
  const b = { ...conn, id: crypto.randomUUID() };
  const bSchema = { tables: [{ name: 'devices', columns: [{ name: 'id', type: 'uuid' }] }] };
  const rows = new Map([[a.id, a], [blocked.id, blocked], [b.id, b]]);
  const schemas = new Map([[a.id, aSchema], [b.id, bSchema], [blocked.id,
    { tables: ['SequelizeMeta', 'audit_events', 'database_connections'].map(name => ({ name, columns: [] })) }]]);
  models.DatabaseConnection.findOne.mockImplementation(async ({ where }) => rows.get(where.id)?.workspace_id === where.workspace_id ? rows.get(where.id) : null);
  models.SchemaCache.findOne.mockImplementation(async ({ where }) => ({ schema_json: schemas.get(where.connection_id) }));
  const first = await get(a.id); expect(first.status).toBe(200);
  const refusal = await get(blocked.id);
  expect(refusal.status).toBe(400);
  expect(refusal.body).toMatchObject({ code: 'SYSTEM_DATABASE_NOT_ALLOWED', retryable: false });
  expect(ai.getRecommendations).toHaveBeenCalledTimes(1);
  const second = await get(b.id);
  expect(second.status).toBe(200);
  expect(second.body.recommendations[0].references[0].table).toBe('devices');
  expect((await get(a.id)).body).toEqual(first.body);
  expect(ai.getRecommendations).toHaveBeenCalledTimes(2);
});

test('in-flight schema changes cannot publish obsolete results', async () => {
  ai.getRecommendations.mockImplementation(async body => {
    schema.tables[0].columns.push({ name: 'changed', type: 'text' }); return payload(body);
  });
  expect((await get()).status).toBe(409);
});

test('fingerprint is stable on ordering; metadata and composite keys are bounded', () => {
  const original = service.metadata(schema);
  const large = { tables: [{ name: 'wide', columns: Array.from({ length: 45 }, (_, i) => ({ name: `c${String(i).padStart(2, '0')}`, type: 'integer', is_primary_key: i === 0 || i === 44 })) },
    { name: 'source', columns: [{ name: 'wide_id', type: 'integer', is_foreign_key: true, references_table: 'wide', references_column: 'c00', references_schema: 'public' }] }] };
  const compact = service.metadata(large).tables;
  expect(compact.find(t => t.name === 'wide').columns).toHaveLength(40);
  expect(compact.find(t => t.name === 'wide').columns[0].is_primary_key).toBe(true);
  expect(compact.find(t => t.name === 'source').columns[0].references_schema).toBeNull();
  expect(service.metadata({ tables: Array.from({ length: 50 }, (_, i) => ({ name: `t${i}`, columns: [] })) }).tables).toHaveLength(40);
  expect(service.metadata({ ...schema, tables: [...schema.tables].reverse() }).fingerprint).toBe(original.fingerprint);
});

test('unknown column and undeclared join responses are rejected', () => {
  const body = service.metadata(schema);
  const data = payload(body); data.recommendations[0].references[0].columns = ['profit'];
  expect(() => service.validate(data, body.tables)).toThrow();
  data.recommendations[0].references = [{ table: 'instruments', columns: [] }, { table: 'instruments', columns: [] }];
  expect(() => service.validate(data, body.tables)).toThrow();
});

test('bounded LRU evicts old connection results', async () => {
  const userContext = { workspaceId: 'lru-test', role: 'ROLE_ADMIN' };
  await service.getRecommendations(userContext, conn, schema);
  for (let i = 0; i < 201; i++) await service.getRecommendations(userContext, { ...conn, id: crypto.randomUUID() }, schema);
  await service.getRecommendations(userContext, conn, schema);
  expect(ai.getRecommendations).toHaveBeenCalledTimes(203);
});

test('schema extraction preserves FK namespace without fetching records', async () => {
  const query = jest.fn().mockResolvedValueOnce({ rows: [{ table_name: 'readings', row_estimate: 2 }] })
    .mockResolvedValueOnce({ rows: [{ column_name: 'sensor_id', data_type: 'integer', is_nullable: 'YES',
      is_primary_key: false, is_foreign_key: true, foreign_table_name: 'sensors', foreign_column_name: 'id', foreign_table_schema: 'private' }] });
  const client = { connect: jest.fn(), query, end: jest.fn().mockResolvedValue() };
  const ctor = jest.spyOn(pg, 'Client').mockImplementation(() => client);
  const { extractSchema } = require('../src/services/schemaExtractor');
  try {
    const extracted = await extractSchema({});
    expect(extracted.tables[0].columns[0].references_schema).toBe('private');
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toContain('JOIN pg_namespace fn');
    expect(query.mock.calls[1][0]).toContain('information_schema.columns');
  } finally { ctor.mockRestore(); }
});

test('AI client uses trusted key and a bounded timeout, without user credentials', async () => {
  const axios = require('axios');
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { recommendations: [] } });
  process.env.AI_SERVICE_URL = 'http://ai.invalid'; process.env.AI_SERVICE_SECRET = 'test-service-key';
  const actual = jest.requireActual('../src/services/aiPipeline.service');
  await actual.getRecommendations({ tables: [] });
  expect(post).toHaveBeenCalledWith('http://ai.invalid/recommendations', { tables: [] }, expect.objectContaining({ timeout: 12000, headers: { 'x-service-key': 'test-service-key' } }));
  post.mockRestore();
});

test('old live API 404 is diagnosed as a missing route; retry recovers through real Axios', async () => {
  const http = require('http');
  const actual = jest.requireActual('../src/services/aiPipeline.service');
  let compatible = false;
  const requests = [];
  const downstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, path: req.url, key: req.headers['x-service-key'],
        contentType: req.headers['content-type'], body: JSON.parse(body) });
      res.writeHead(compatible ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(compatible ? payload(JSON.parse(body)) : { detail: 'Not Found' }));
    });
  });
  await new Promise(resolve => downstream.listen(0, '127.0.0.1', resolve));
  const savedUrl = process.env.AI_SERVICE_URL, savedKey = process.env.AI_SERVICE_SECRET;
  process.env.AI_SERVICE_URL = `http://127.0.0.1:${downstream.address().port}`;
  process.env.AI_SERVICE_SECRET = 'internal-key-never-log';
  ai.getRecommendations.mockImplementation(actual.getRecommendations);
  try {
    const failed = await get();
    expect(failed.status).toBe(502);
    expect(failed.body).toEqual({ error: expect.stringContaining('Restart the AI service'),
      code: 'AI_RECOMMENDATIONS_ROUTE_MISSING', request_id: expect.any(String) });
    expect(logger.warn).toHaveBeenCalledWith('Recommendations unavailable', expect.objectContaining({
      requestId: failed.body.request_id, code: 'ERR_BAD_REQUEST', upstreamStatus: 404,
      upstreamMethod: 'POST', upstreamEndpoint: '/recommendations', upstreamBody: { detail: 'Not Found' },
    }));
    compatible = true;
    const retried = await get();
    expect(retried.status).toBe(200);
    expect(retried.body.connection_id).toBe(conn.id);
    expect(retried.body.recommendations[0].references[0].table).toBe('instruments');
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ method: 'POST', path: '/recommendations', key: 'internal-key-never-log', contentType: expect.stringContaining('application/json') });
    expect(requests[0].body).toEqual(service.metadata(schema).tables.length ? { tables: service.metadata(schema).tables } : { tables: [] });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('internal-key-never-log');
  } finally {
    process.env.AI_SERVICE_URL = savedUrl; process.env.AI_SERVICE_SECRET = savedKey;
    await new Promise(resolve => downstream.close(resolve));
  }
});

test.each([
  [401, 502, 'AI_SERVICE_AUTH_FAILED'], [403, 502, 'AI_SERVICE_AUTH_FAILED'],
  [405, 502, 'AI_RECOMMENDATIONS_ROUTE_MISSING'], [422, 502, 'AI_RECOMMENDATIONS_REQUEST_REJECTED'],
  [429, 503, 'AI_SERVICE_UNAVAILABLE'], [500, 503, 'AI_SERVICE_UNAVAILABLE'], [503, 503, 'AI_SERVICE_UNAVAILABLE'],
])('downstream %s becomes safe %s with code %s', async (upstream, status, code) => {
  ai.getRecommendations.mockRejectedValue({ name: 'AxiosError', code: 'ERR_BAD_REQUEST', response: {
    status: upstream, data: { detail: 'untrusted-sensitive-response', api_key: 'never-log-key' },
  }, config: { headers: { 'x-service-key': 'never-log-key' } } });
  const response = await get();
  expect(response.status).toBe(status); expect(response.body.code).toBe(code);
  expect(response.body.request_id).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.stringify([response.body, logger.warn.mock.calls])).not.toMatch(/never-log-key|untrusted-sensitive-response/);
});

test('422 diagnostics retain validation location/type and omit schema input and context', async () => {
  ai.getRecommendations.mockRejectedValue({ name: 'AxiosError', code: 'ERR_BAD_REQUEST', response: { status: 422, data: { detail: [
    { loc: ['body', 'tables', 0, 'columns', 0, 'nullable'], type: 'bool_type', msg: 'secret-msg', input: 'secret-input', ctx: { api_key: 'secret-key' } },
  ] } } });
  expect((await get()).status).toBe(502);
  expect(logger.warn).toHaveBeenCalledWith('Recommendations unavailable', expect.objectContaining({ upstreamStatus: 422,
    upstreamBody: { detail: [{ loc: ['body', 'tables', 0, 'columns', 0, 'nullable'], type: 'bool_type' }] },
  }));
  expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret-msg|secret-input|secret-key/);
});

test.each([['ECONNREFUSED', 503, 'AI_SERVICE_UNAVAILABLE'], ['ECONNABORTED', 504, 'AI_RECOMMENDATIONS_TIMEOUT'],
  ['ETIMEDOUT', 504, 'AI_RECOMMENDATIONS_TIMEOUT']])('transport %s maps to %s and retry remains possible', async (code, status, publicCode) => {
  ai.getRecommendations.mockRejectedValue({ name: 'AxiosError', code });
  const failed = await get(); expect(failed.status).toBe(status); expect(failed.body.code).toBe(publicCode);
  ai.getRecommendations.mockImplementation(async body => payload(body));
  expect((await get()).status).toBe(200);
});
