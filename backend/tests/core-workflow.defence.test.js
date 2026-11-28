// CORE-02: real Express/auth/persistence/executor/PG; only AI transport is mocked.
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));
const request = require('supertest');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { Client } = require('pg');
const app = require('../src/app');
const ai = require('../src/services/aiPipeline.service');
const { AuditEvent } = require('../src/models');
const { encrypt } = require('../src/services/encryption.service');
const { executeReadOnly } = require('../src/services/executor.service');
const { approvedResponse } = require('./helpers/pipeline');
const { resetData, createUser, createConnection, authHeader, closeAll, DEMO } = require('./helpers/fixtures');

afterAll(closeAll);

test('CORE-02: query execution, replay and authorization stay correct within a local request budget', async () => {
  await resetData();
  const owner = await createUser({ role: 'ROLE_EDITOR' });
  const viewer = await createUser({ role: 'ROLE_VIEWER', workspace: { id: owner.workspace_id } });
  const foreign = await createUser();
  const connection = await createConnection({ workspace_id: owner.workspace_id, created_by: owner.id,
    overrides: { db_username: DEMO.readonly.user, encrypted_password: encrypt(DEMO.readonly.password) } });
  const db = new Client({ host: DEMO.host, port: DEMO.port, database: DEMO.database,
    user: DEMO.readonly.user, password: DEMO.readonly.password });
  await db.connect();
  let expected;
  try { expected = (await db.query('SELECT id FROM customers')).rows.length; }
  finally { await db.end(); }
  const sql = 'SELECT COUNT(*) AS customer_count FROM customers LIMIT 1000';
  ai.callAIPipeline.mockResolvedValue(approvedResponse(sql));
  const created = await request(app).post('/api/conversations').set(authHeader(owner)).send({ connection_id: connection.id });
  expect(created.status).toBe(201);
  const conversationId = created.body.conversation.id;
  const timings = [];
  const budgetMs = 5000;
  for (let sample = 0; sample < 5; sample++) {
    const body = { question: 'How many customers are there?', connection_id: connection.id,
      conversation_id: conversationId, client_request_id: crypto.randomUUID(), sql: 'DELETE FROM customers' };
    const started = performance.now();
    const answer = await request(app).post('/api/ask').set(authHeader(owner)).send(body);
    timings.push(Number((performance.now() - started).toFixed(3)));
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ status: 'EXECUTED', history_saved: true, result: { rows: [[expected]] } });
    expect(answer.body.sql).toBe(sql);
    const execution = await AuditEvent.findAll({ where: { trace_id: answer.body.trace_id, event_type: 'EXECUTED' } });
    expect(execution).toHaveLength(1);
    const calls = ai.callAIPipeline.mock.calls.length;
    const replay = await request(app).post('/api/ask').set(authHeader(owner)).send(body);
    expect(replay.status).toBe(200);
    expect(replay.body.turn_id).toBe(answer.body.turn_id);
    expect(replay.body.result.rows).toEqual([[expected]]);
    expect(ai.callAIPipeline).toHaveBeenCalledTimes(calls);
    expect(await AuditEvent.count({ where: { trace_id: answer.body.trace_id, event_type: 'EXECUTED' } })).toBe(1);
  }
  const calls = ai.callAIPipeline.mock.calls.length;
  expect((await request(app).post('/api/ask').set(authHeader(viewer)).send({
    question: 'How many customers?', connection_id: connection.id })).status).toBe(403);
  expect((await request(app).post('/api/ask').set(authHeader(foreign)).send({
    question: 'How many customers?', connection_id: connection.id })).status).toBe(404);
  expect(ai.callAIPipeline).toHaveBeenCalledTimes(calls);
  // Independent defense: even a write passed directly to the executor fails.
  await expect(executeReadOnly(connection, 'DELETE FROM customers')).rejects.toMatchObject({ code: '25006' });
  expect((await executeReadOnly(connection, sql)).rows).toEqual([[expected]]);
  const report = { test_id: 'CORE-02', samples: timings.length, elapsed_ms: timings,
    per_sample_budget_ms: budgetMs, median_ms: [...timings].sort((a, b) => a - b)[2], max_ms: Math.max(...timings),
    boundary: 'Real Express/auth/private PostgreSQL/audit/history/read-only executor; AI transport mocked',
    scope: 'Five sequential local requests; excludes fixture setup and duplicate replays; not Qwen or load performance' };
  if (process.env.DATASPHERE_EVIDENCE_DIR) fs.writeFileSync(
    path.join(process.env.DATASPHERE_EVIDENCE_DIR, 'core-02-timings.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  expect(Math.max(...timings)).toBeLessThan(budgetMs);
});
