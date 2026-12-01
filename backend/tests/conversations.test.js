jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));
const request = require('supertest');
const crypto = require('crypto');
const app = require('../src/app');
const ai = require('../src/services/aiPipeline.service');
const { Conversation, ConversationTurn, AuditEvent, Role } = require('../src/models');
const history = require('../src/services/conversation.service');
const { toEnvelope, toPublicResponse, snapshot, MAX_SNAPSHOT_BYTES, MAX_RESPONSE_BYTES } = require('../src/services/conversationResponse');
const { resetData, createUser, createConnection, authHeader, closeAll } = require('./helpers/fixtures');
const { approvedResponse, blockedResponse, clarifyResponse, failedResponse } = require('./helpers/pipeline');

let owner, colleague, foreign, viewer, connection;
const sql = "SELECT 'East' AS region, 12::int AS revenue";
const post = (path, user, body) => request(app).post(path).set(authHeader(user)).send(body);
const get = (path, user = owner) => request(app).get(path).set(authHeader(user));
const create = async (user = owner, conn = connection) => (await post('/api/conversations', user, { connection_id: conn.id })).body.conversation;
const ask = (c, extra = {}, user = owner) => post('/api/ask', user, {
  question: 'revenue by region', connection_id: connection.id, conversation_id: c.id, client_request_id: crypto.randomUUID(), ...extra,
});

beforeAll(async () => {
  await resetData();
  owner = await createUser({ role: 'ROLE_EDITOR' });
  colleague = await createUser({ role: 'ROLE_ADMIN', workspace: { id: owner.workspace_id } });
  foreign = await createUser();
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace: { id: owner.workspace_id } });
  connection = await createConnection({ workspace_id: owner.workspace_id, created_by: colleague.id });
});
afterAll(closeAll);
beforeEach(() => { ai.callAIPipeline.mockReset(); ai.callAIPipeline.mockResolvedValue(approvedResponse(sql)); });

test('connection metadata and ownership come from trusted records, not the request', async () => {
  const r = await post('/api/conversations', owner, { connection_id: connection.id, owner_id: foreign.id, database_type: 'mongodb' });
  expect(r.status).toBe(201);
  expect(r.body.conversation.database_type).toBe('postgresql');
  const c = await Conversation.findByPk(r.body.conversation.id);
  expect(c.owner_id).toBe(owner.id);
  expect(c.workspace_id).toBe(owner.workspace_id);
  expect((await get('/api/conversations', colleague)).body.conversations).toEqual([]);
  expect((await post('/api/conversations', foreign, { connection_id: connection.id })).status).toBe(404);
});

test('anonymous and Viewer requests are denied', async () => {
  expect((await request(app).get('/api/conversations')).status).toBe(401);
  expect((await get('/api/conversations', viewer)).status).toBe(403);
  expect((await post('/api/conversations', viewer, { connection_id: connection.id })).status).toBe(403);
});

test('same-workspace Admin and foreign workspace cannot read, rename, delete, ask or update another user history', async () => {
  const c = await create();
  const answer = await ask(c);
  for (const user of [colleague, foreign]) {
    expect((await get(`/api/conversations/${c.id}`, user)).status).toBe(404);
    expect((await request(app).patch(`/api/conversations/${c.id}`).set(authHeader(user)).send({ title: 'stolen' })).status).toBe(404);
    expect((await request(app).delete(`/api/conversations/${c.id}`).set(authHeader(user))).status).toBe(404);
    expect((await request(app).patch(`/api/conversations/${c.id}/turns/${answer.body.turn_id}`).set(authHeader(user)).send({ chart_config: { type: 'table' } })).status).toBe(404);
  }
  expect((await ask(c, {}, colleague)).status).toBe(404);
});

test('persists exact analytics and restores without calling AI or executing again', async () => {
  const c = await create();
  const a = await ask(c);
  expect(a.status).toBe(200);
  expect(a.body.history_saved).toBe(true);
  expect(a.body.result.rows).toEqual([['East', 12]]);
  ai.callAIPipeline.mockClear();
  const before = await AuditEvent.count({ where: { trace_id: a.body.trace_id } });
  const loaded = await get(`/api/conversations/${c.id}`);
  const turn = loaded.body.turns[0];
  expect(turn.response.version).toBe(1);
  expect(turn.response.query).toEqual({ language: 'sql', value: a.body.sql });
  expect(turn.response.result.kind).toBe('table');
  expect(turn.response.result.rows).toEqual(a.body.result.rows);
  expect(turn.response.result.columns).toEqual(a.body.result.columns);
  expect(turn.response.analysis.validation).toEqual(a.body.validation);
  expect(turn.response.analysis.attempts).toEqual(a.body.attempts);
  expect(turn.response.execution.database_type).toBe('postgresql');
  expect(turn.response.execution.schema_hash).toBeTruthy();
  expect(ai.callAIPipeline).not.toHaveBeenCalled();
  expect(await AuditEvent.count({ where: { trace_id: a.body.trace_id } })).toBe(before);
  expect(JSON.stringify((await AuditEvent.findAll({ where: { trace_id: a.body.trace_id } })).map(e => e.payload))).not.toContain('"rows"');
});

test.each([
  ['BLOCKED', () => blockedResponse('DELETE FROM orders', ['writes blocked'])],
  ['CLARIFY', () => clarifyResponse('Which year?')],
  ['FAILED', () => failedResponse()],
  ['EXEC_FAILED', () => approvedResponse('SELECT missing_column FROM orders')],
])('persists %s outcomes', async (status, response) => {
  ai.callAIPipeline.mockResolvedValue(response());
  const c = await create();
  const a = await ask(c);
  expect(a.body.status).toBe(status);
  expect((await get(`/api/conversations/${c.id}`)).body.turns[0].response.status).toBe(status);
});

test('pipeline transport failures are saved and replayed without a second execution', async () => {
  ai.callAIPipeline.mockRejectedValue(new Error('offline'));
  const c = await create(), id = crypto.randomUUID();
  const a = await ask(c, { client_request_id: id });
  expect(a.status).toBe(502);
  expect(a.body.history_saved).toBe(true);
  const b = await ask(c, { client_request_id: id });
  expect(b.status).toBe(502);
  expect(b.body.trace_id).toBe(a.body.trace_id);
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(1);
});

test.each([
  [{ code: 'ECONNABORTED' }, 504, 'generation took too long'],
  [{ response: { status: 503, data: { detail: { code: 'MODEL_LOADING' } } } }, 503, 'model is loading'],
  [{ response: { status: 503, data: { detail: { code: 'MODEL_ERROR' } } } }, 503, 'model could not load'],
])('pipeline readiness and timeout failures have distinct persisted messages', async (failure, status, message) => {
  ai.callAIPipeline.mockRejectedValue(Object.assign(new Error('private detail'), failure));
  const c = await create();
  const r = await ask(c);
  expect(r.status).toBe(status);
  expect(r.body.message).toContain(message);
  expect(r.body.message).not.toContain('private detail');
  expect(r.body.history_saved).toBe(true);
  expect((await get(`/api/conversations/${c.id}`)).body.turns[0].response.message).toBe(r.body.message);
});

test('completed duplicate requests replay, conflicting reuse fails, ordering is stable', async () => {
  const c = await create(), id = crypto.randomUUID();
  const a = await ask(c, { client_request_id: id });
  const b = await ask(c, { client_request_id: id });
  expect(b.body.trace_id).toBe(a.body.trace_id);
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(1);
  expect((await ask(c, { client_request_id: id, question: 'other' })).status).toBe(409);
  await ask(c, { question: 'next question' });
  const loaded = await get(`/api/conversations/${c.id}?limit=1&page=2`);
  expect(loaded.body.total).toBe(2);
  expect(loaded.body.turns[0].sequence).toBe(2);
});

test('pending duplicates do not generate again; another question and deletion are refused', async () => {
  const c = await create(), id = crypto.randomUUID();
  let finish;
  ai.callAIPipeline.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const running = ask(c, { client_request_id: id }).then(r => r);
  while (!finish) await new Promise(resolve => setTimeout(resolve, 10));
  expect((await ask(c, { client_request_id: id })).status).toBe(202);
  expect((await ask(c)).status).toBe(409);
  expect((await request(app).delete(`/api/conversations/${c.id}`).set(authHeader(owner))).status).toBe(409);
  expect((await get(`/api/conversations/${c.id}`)).body.pending).toBeTruthy();
  finish(approvedResponse(sql));
  expect((await running).body.status).toBe('EXECUTED');
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(1);
});

test('expired turns become interrupted without being executed', async () => {
  const c = await create();
  await ConversationTurn.create({ conversation_id: c.id, sequence: 1, client_request_id: crypto.randomUUID(),
    trace_id: crypto.randomUUID(), question: 'interrupted', created_at: new Date(Date.now() - history.PENDING_TTL_MS - 1000) });
  const loaded = await get(`/api/conversations/${c.id}`);
  expect(loaded.body.turns[0].state).toBe('INTERRUPTED');
  expect(loaded.body.pending).toBeNull();
  expect(ai.callAIPipeline).not.toHaveBeenCalled();
});

test('chart changes are persisted and cannot alter query, response or ownership', async () => {
  const c = await create(), a = await ask(c);
  const path = `/api/conversations/${c.id}/turns/${a.body.turn_id}`;
  const r = await request(app).patch(path).set(authHeader(owner)).send({ chart_config: { type: 'bar', x: 0, y: [1] }, response: {}, owner_id: colleague.id });
  expect(r.status).toBe(200);
  const turn = (await get(`/api/conversations/${c.id}`)).body.turns[0];
  expect(turn.chart_config).toEqual({ type: 'bar', x: 0, y: [1] });
  expect(turn.response.query.value).toBe(a.body.sql);
  expect((await request(app).patch(path).set(authHeader(owner)).send({ chart_config: { type: 'bar', x: 99 } })).status).toBe(422);
  const other = await create();
  expect((await request(app).patch(`/api/conversations/${other.id}/turns/${a.body.turn_id}`).set(authHeader(owner)).send({ chart_config: { type: 'table' } })).status).toBe(404);
});

test('private trace cannot be rerun or pinned by a colleague; explicit owner pin is shared', async () => {
  const c = await create(), a = await ask(c);
  const rerun = user => post(`/api/queries/${a.body.trace_id}/rerun`, user, {});
  expect((await rerun(colleague)).status).toBe(404);
  expect((await post('/api/insights', colleague, { title: 'stolen', trace_id: a.body.trace_id, chart_config: { type: 'table' } })).status).toBe(404);
  const pin = await post('/api/insights', owner, { title: 'shared', trace_id: a.body.trace_id, chart_config: { type: 'table' } });
  expect(pin.status).toBe(201);
  expect((await rerun(viewer)).status).toBe(200);
  await request(app).delete(`/api/conversations/${c.id}`).set(authHeader(owner));
  expect(await ConversationTurn.count({ where: { conversation_id: c.id } })).toBe(0);
  expect((await get(`/api/insights/${pin.body.insight.id}`, viewer)).status).toBe(200);
  expect(await AuditEvent.count({ where: { trace_id: a.body.trace_id } })).toBeGreaterThan(0);
});

test('deleting private history does not expose its unpinned trace', async () => {
  const c = await create(), a = await ask(c);
  await request(app).delete(`/api/conversations/${c.id}`).set(authHeader(owner));
  expect((await post(`/api/queries/${a.body.trace_id}/rerun`, colleague, {})).status).toBe(404);
});

test('history survives soft-deleted connections and remains readable without executing', async () => {
  const conn = await createConnection({ workspace_id: owner.workspace_id, created_by: owner.id });
  const c = await create(owner, conn);
  const a = await ask(c, { connection_id: conn.id });
  await conn.destroy();
  const loaded = await get(`/api/conversations/${c.id}`);
  expect(loaded.status).toBe(200);
  expect(loaded.body.connection_available).toBe(false);
  expect(loaded.body.turns[0].response.result.rows).toEqual(a.body.result.rows);
});

test('MongoDB metadata and document snapshots use the same history API; SQL pipeline is never invoked', async () => {
  const conn = await createConnection({ workspace_id: owner.workspace_id, created_by: owner.id, withSchema: false, overrides: { db_type: 'mongodb' } });
  const c = await create(owner, conn);
  expect(c.database_type).toBe('mongodb');
  const docs = [{ _id: { $oid: '507f1f77bcf86cd799439011' }, nested: { tags: ['a', 'b'] } }];
  const envelope = toEnvelope({ status: 'EXECUTED', query: { language: 'mongodb', value: { collection: 'sales', pipeline: [{ $match: { active: true } }] } },
    result: { kind: 'documents', documents: docs } }, { question: 'sales', connection_id: conn.id, database_type: conn.db_type });
  await ConversationTurn.create({ conversation_id: c.id, sequence: 1, client_request_id: crypto.randomUUID(), trace_id: crypto.randomUUID(), question: 'sales', state: 'COMPLETE', response: envelope });
  await Conversation.update({ next_sequence: 2 }, { where: { id: c.id } });
  const loaded = await get(`/api/conversations/${c.id}`);
  expect(loaded.body.turns[0].response.result.documents).toEqual(docs);
  expect(loaded.body.turns[0].response.query.language).toBe('mongodb');
  expect(toPublicResponse(envelope).sql).toBeUndefined();
  const missingSchema = await ask(c, { connection_id: conn.id });
  expect(missingSchema.status).toBe(400);
  expect(missingSchema.body.error).toBe(
    'Schema not extracted yet. Refresh the connection schema.',
  );
  expect(ai.callAIPipeline).not.toHaveBeenCalled();
});

test('response snapshots are bounded by rows and UTF-8 bytes without altering source data', () => {
  const original = { columns: [{ name: 'text', kind: 'text' }], rows: Array.from({ length: 1100 }, () => ['x'.repeat(2000)]), rowCount: 1100 };
  const saved = snapshot(original);
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
  expect(saved.snapshot_truncated).toBe(true);
  expect(saved.row_count).toBe(1100);
  expect(original.rows).toHaveLength(1100);
  expect(snapshot({ kind: 'documents', documents: Array.from({ length: 1001 }, (_, i) => ({ i })) }).documents).toHaveLength(1000);
  expect(() => snapshot({ columns: [{ name: 'x'.repeat(MAX_SNAPSHOT_BYTES) }], rows: [] })).toThrow('metadata exceeds');
});

test('persistence failures are explicit and never silently repeat inference', async () => {
  const c = await create();
  const spy = jest.spyOn(history, 'complete').mockRejectedValueOnce(new Error('storage unavailable'));
  const a = await ask(c);
  spy.mockRestore();
  expect(a.status).toBe(503);
  expect(a.body.history_saved).toBe(false);
  expect(a.body.error).toContain('could not be saved');
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(1);
});

test('an oversized analysis envelope returns 503/history_saved:false and replay never repeats execution', async () => {
  const c = await create();
  const client_request_id = crypto.randomUUID();
  const response = approvedResponse(sql);
  response.reasoning_trace = ['x'.repeat(MAX_RESPONSE_BYTES)];
  ai.callAIPipeline.mockResolvedValueOnce(response);
  const a = await ask(c, { client_request_id });
  expect(a.status).toBe(503);
  expect(a.body).toMatchObject({ status: 'EXECUTED', history_saved: false,
    error: 'The answer could not be saved. Reopen the conversation before submitting again.' });
  const turn = await ConversationTurn.findByPk(a.body.turn_id);
  expect(turn.state).toBe('PENDING');
  expect(turn.response).toBeNull();
  const executions = await AuditEvent.count({ where: { trace_id: a.body.trace_id, event_type: 'EXECUTED' } });
  expect(executions).toBe(1);
  const replay = await ask(c, { client_request_id });
  expect(replay.status).toBe(202);
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(1);
  expect(await AuditEvent.count({ where: { trace_id: a.body.trace_id, event_type: 'EXECUTED' } })).toBe(executions);
});

test('rename, malformed IDs, invalid pagination, request IDs and connection mismatches are handled', async () => {
  const c = await create();
  expect((await request(app).patch(`/api/conversations/${c.id}`).set(authHeader(owner)).send({ title: 'My analysis' })).body.conversation.title).toBe('My analysis');
  expect((await get('/api/conversations/not-a-uuid')).status).toBe(404);
  expect((await get('/api/conversations?limit=10000')).status).toBe(422);
  expect((await ask(c, { client_request_id: 'bad' })).status).toBe(422);
  const conn = await createConnection({ workspace_id: owner.workspace_id, created_by: owner.id });
  expect((await ask(c, { connection_id: conn.id })).status).toBe(409);
});

test('failure to save the initial turn prevents inference and execution', async () => {
  const c = await create();
  const spy = jest.spyOn(ConversationTurn, 'create').mockRejectedValueOnce(new Error('storage unavailable'));
  const r = await ask(c);
  spy.mockRestore();
  expect(r.status).toBe(500);
  expect(ai.callAIPipeline).not.toHaveBeenCalled();
  expect(await ConversationTurn.count({ where: { conversation_id: c.id } })).toBe(0);
});

test('live suspension and role changes deny access; deleting an account cascades its private history', async () => {
  const person = await createUser({ role: 'ROLE_EDITOR', workspace: { id: owner.workspace_id } });
  const c = await create(person);
  expect((await get(`/api/conversations/${c.id}`, person)).status).toBe(200);
  await person.update({ status: 'SUSPENDED' });
  expect((await get(`/api/conversations/${c.id}`, person)).status).toBe(403);
  const role = await Role.findOne({ where: { role_name: 'ROLE_VIEWER' } });
  await person.update({ status: 'ACTIVE', role_id: role.id });
  expect((await get(`/api/conversations/${c.id}`, person)).status).toBe(403);
  await person.destroy();
  expect(await Conversation.findByPk(c.id)).toBeNull();
});

test('hybrid context contains only the last three owned prior questions and ignores browser context', async () => {
  const unrelated = await create(colleague);
  await ask(unrelated, { question: 'PRIVATE_OTHER_CONVERSATION' }, colleague);
  const c = await create();
  for (let i = 0; i < 4; i++) {
    expect((await ask(c, { question: `Context question ${i}` })).body.status).toBe('EXECUTED');
  }
  const result = await ask(c, { question: 'Show the same results again',
    conversation_context: [{ question: 'BROWSER_INJECTED_CONTEXT' }] });
  expect(result.body.status).toBe('EXECUTED');
  const options = ai.callAIPipeline.mock.calls.at(-1)[3];
  expect(options.conversationContext).toEqual([
    { question: 'Context question 1' }, { question: 'Context question 2' }, { question: 'Context question 3' },
  ]);
  expect(JSON.stringify(options)).not.toMatch(/PRIVATE_OTHER_CONVERSATION|BROWSER_INJECTED_CONTEXT|rows|revenue/);
});

test('hybrid model unavailability stays ERROR, never executes and survives history restoration', async () => {
  ai.callAIPipeline.mockResolvedValue({ status: 'ERROR', error_code: 'INTENT_MODEL_UNAVAILABLE',
    error: 'The local intent model is unavailable.', stages: [] });
  const c = await create();
  const result = await ask(c);
  expect(result.body.status).toBe('ERROR');
  expect(result.body.error_code).toBe('INTENT_MODEL_UNAVAILABLE');
  expect(result.body.message).toMatch(/unavailable or timed out/);
  expect(await AuditEvent.count({ where: { trace_id: result.body.trace_id, event_type: 'EXECUTED' } })).toBe(0);
  const restored = (await get(`/api/conversations/${c.id}`)).body.turns[0].response;
  expect(restored.error_code).toBe('INTENT_MODEL_UNAVAILABLE');
  expect(restored.status).toBe('ERROR');
});
