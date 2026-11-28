const request = require('supertest');
const axios = require('axios');
const app = require('../src/app');
const ai = require('../src/services/aiPipeline.service');
const { resetData, createUser, authHeader, closeAll } = require('./helpers/fixtures');
let editor, viewer, get;
beforeAll(async () => { await resetData(); editor = await createUser({ role: 'ROLE_EDITOR' }); viewer = await createUser({ role: 'ROLE_VIEWER' }); });
beforeEach(() => { get = jest.spyOn(axios, 'get'); });
afterEach(() => jest.restoreAllMocks());
afterAll(closeAll);

test('readiness proxy is authenticated and permission-gated', async () => {
  expect((await request(app).get('/api/ai/status')).status).toBe(401);
  expect((await request(app).get('/api/ai/status').set(authHeader(viewer))).status).toBe(403);
  expect(get).not.toHaveBeenCalled();
});
test.each(['ready', 'loading', 'error'])('proxies safe %s state without exposing internal details', async state => {
  get.mockResolvedValue({ data: { state, model_loaded: state === 'ready', device: 'cpu', model_error: 'private path', secret: 'hidden' } });
  const r = await request(app).get('/api/ai/status').set(authHeader(editor));
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({ state, model_loaded: state === 'ready', device: 'cpu' });
  expect(JSON.stringify(r.body)).not.toMatch(/private path|hidden|test-service-key/);
  expect(get).toHaveBeenCalledWith(`${process.env.AI_SERVICE_URL}/ready`, expect.objectContaining({ timeout: 5000, headers: { 'x-service-key': 'test-service-key' } }));
});
test.each([new Error('offline'), { response: { status: 401 } }])('failed readiness produces a safe unavailable state', async error => {
  get.mockRejectedValue(error);
  expect(await ai.getModelStatus()).toMatchObject({ state: 'unavailable', model_loaded: false });
});
test('malformed readiness cannot enable inference', async () => {
  get.mockResolvedValue({ data: { status: 'ok' } });
  expect(await ai.getModelStatus()).toMatchObject({ state: 'unavailable', model_loaded: false });
});
test('timeout defaults to 180 seconds and supports positive integer overrides', () => {
  const saved = process.env.AI_TIMEOUT_MS;
  try {
    for (const value of ['', '-1', 'invalid', '0', '1.5']) { process.env.AI_TIMEOUT_MS = value; expect(ai.timeoutMs()).toBe(180000); }
    process.env.AI_TIMEOUT_MS = '200000'; expect(ai.timeoutMs()).toBe(200000);
  } finally { process.env.AI_TIMEOUT_MS = saved; }
});
