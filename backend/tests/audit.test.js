/**
 * Audit trail (plan Phase 4, gate G4): audit_events is append-only at the
 * database level; one question produces one complete, ordered event chain
 * under a single trace_id; blocked questions write a SECURITY event; security
 * events (logins, lockout, role / user / connection changes) are recorded;
 * payloads never contain secrets or result rows. Also: Winston redaction.
 *
 * The AI service is MOCKED (the real model is never loaded in tests).
 */
jest.mock('../src/services/aiPipeline.service', () => ({ callAIPipeline: jest.fn() }));

const { Writable } = require('stream');
const winston  = require('winston');
const request  = require('supertest');
const app      = require('../src/app');
const aiPipeline = require('../src/services/aiPipeline.service');
const audit    = require('../src/services/audit.service');
const logger   = require('../src/config/logger');
const { redactString, redactValue } = require('../src/utils/redact');
const { sequelize, AuditEvent } = require('../src/models');
const {
  PASSWORD, DEMO, resetData, createWorkspace, createUser, authHeader, createConnection, closeAll,
} = require('./helpers/fixtures');
const {
  approvedResponse, correctedResponse, blockedResponse, clarifyResponse, failedResponse,
} = require('./helpers/pipeline');

let ws, admin, editor, conn;

beforeAll(async () => {
  await resetData();
  ws     = await createWorkspace('Audit Workspace');
  admin  = await createUser({ role: 'ROLE_ADMIN',  workspace: ws });
  editor = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
  conn   = await createConnection({ workspace_id: ws.id, created_by: admin.id });
});
afterAll(closeAll);
beforeEach(() => aiPipeline.callAIPipeline.mockReset());

const eventsOf = (traceId) => AuditEvent.findAll({ where: { trace_id: traceId }, order: [['id', 'ASC']] });
const ask = (user, question, extra = {}) => request(app).post('/api/ask').set(authHeader(user))
  .send({ question, connection_id: conn.id, ...extra });

// ── Immutability (gate G4, part 1) ──────────────────────────────────────────
describe('audit_events is append-only', () => {
  let row;
  beforeAll(async () => {
    row = await audit.record({ workspaceId: ws.id, userId: admin.id, eventType: 'LOGIN_SUCCESS',
      payload: { email: 'x@example.com' } });
  });

  test.each([
    ['UPDATE', () => `UPDATE "audit_events" SET "severity" = 'INFO', "payload" = '{}' WHERE "id" = ${row.id}`],
    ['DELETE', () => `DELETE FROM "audit_events" WHERE "id" = ${row.id}`],
    ['TRUNCATE', () => 'TRUNCATE "audit_events"'],
  ])('%s is rejected by the trigger', async (_op, sql) => {
    await expect(sequelize.query(sql())).rejects.toThrow('audit_events is append-only');
    const again = await AuditEvent.findByPk(row.id);
    expect(again).not.toBeNull();
    expect(again.payload).toEqual({ email: 'x@example.com' });
  });

  test('the ORM cannot update or destroy a row either', async () => {
    await expect(row.update({ severity: 'WARN' })).rejects.toThrow(/append-only/);
    await expect(row.destroy()).rejects.toThrow(/append-only/);
    await expect(AuditEvent.destroy({ where: { id: row.id } })).rejects.toThrow(/append-only/);
  });

  test('the severity CHECK constraint holds', async () => {
    await expect(sequelize.query(
      `INSERT INTO "audit_events" ("trace_id", "workspace_id", "event_type", "severity")
       VALUES (gen_random_uuid(), '${ws.id}', 'QUESTION', 'CRITICAL')`)).rejects.toThrow(/check constraint/i);
  });
});

// ── One question → one complete chain (gate G4, part 2) ─────────────────────
describe('POST /api/ask writes the full event chain', () => {
  const SQL = 'SELECT c.region, SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id ' +
              'GROUP BY c.region ORDER BY revenue DESC LIMIT 1000';
  let res, events, aiCalls;

  beforeAll(async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(approvedResponse(SQL));
    res = await ask(editor, 'revenue by region');
    aiCalls = [...aiPipeline.callAIPipeline.mock.calls];
    events = await eventsOf(res.body.trace_id);
  });

  test('QUESTION → INTENT → PLAN → GENERATED → VALIDATED → EXECUTED, one trace id, in id order', () => {
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('EXECUTED');
    expect(events.map(e => e.event_type))
      .toEqual(['QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'EXECUTED']);
    const ids = events.map(e => Number(e.id));
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    for (const e of events) {
      expect(e).toMatchObject({ trace_id: res.body.trace_id, workspace_id: ws.id,
        user_id: editor.id, connection_id: conn.id });
    }
  });

  test('the trace id was handed to the AI client', () => {
    expect(aiCalls).toHaveLength(1);
    const [question, schema, connectionId, opts] = aiCalls[0];
    expect(question).toBe('revenue by region');
    expect(schema.tables.map(t => t.name)).toEqual(expect.arrayContaining(['orders', 'customers']));
    expect(connectionId).toBe(conn.id);
    expect(opts).toEqual({ traceId: res.body.trace_id });
  });

  test('the AI client sends it as X-Trace-Id with the service key and a 180 s timeout', async () => {
    const axios = require('axios');
    const real  = jest.requireActual('../src/services/aiPipeline.service');
    const spy   = jest.spyOn(axios, 'post').mockResolvedValue({ data: { status: 'CLARIFY' } });
    try {
      await real.callAIPipeline('q', { tables: [] }, conn.id, { traceId: res.body.trace_id });
      const [url, body, config] = spy.mock.calls[0];
      expect(url).toBe(`${process.env.AI_SERVICE_URL}/pipeline/run`);
      expect(body).toEqual({ user_prompt: 'q', schema_json: { tables: [] }, connection_id: conn.id });
      expect(config.headers).toEqual({ 'x-service-key': 'test-service-key', 'X-Trace-Id': res.body.trace_id });
      expect(config.timeout).toBe(180000);
    } finally {
      spy.mockRestore();
    }
  });

  test('event payloads follow the contract', () => {
    const by = Object.fromEntries(events.map(e => [e.event_type, e]));
    expect(by.QUESTION.payload).toEqual({ question: 'revenue by region' });
    expect(by.INTENT.payload).toMatchObject({ intent: 'AGGREGATE', confidence: 0.92 });
    expect(by.VALIDATED.payload).toEqual({ status: 'APPROVED', sql: SQL, errors: [],
      trace: ['read-only check passed', 'tables exist'], attempt: 1 });
    expect(Object.keys(by.EXECUTED.payload).sort()).toEqual(['duration_ms', 'row_count', 'truncated']);
    expect(by.EXECUTED.payload.row_count).toBe(4);
    expect(by.EXECUTED.latency_ms).toBe(by.EXECUTED.payload.duration_ms);
    expect(by.GENERATED.latency_ms).toBe(900);
    expect(events.every(e => e.severity === 'INFO')).toBe(true);
  });

  test('the response has the contract shape (rows as arrays, columns with kinds)', () => {
    const b = res.body;
    expect(Object.keys(b).sort()).toEqual(['attempts', 'clarify_message', 'intent', 'message', 'plan',
      'question', 'reasoning_trace', 'result', 'sql', 'status', 'trace_id', 'validation']);
    expect(b.sql).toBe(SQL);
    expect(b.validation).toEqual({ status: 'APPROVED', errors: [], trace: ['read-only check passed', 'tables exist'] });
    expect(b.attempts).toEqual([{ attempt: 1, sql: SQL, status: 'APPROVED', errors: [] }]);
    expect(b.result.columns).toEqual([{ name: 'region', kind: 'text' }, { name: 'revenue', kind: 'number' }]);
    expect(b.result.rows).toHaveLength(4);
    expect(typeof b.result.rows[0][1]).toBe('number');
    expect(b.result).toMatchObject({ rowCount: 4, truncated: false, durationMs: expect.any(Number) });
  });

  test('no result rows and no secrets in any payload', async () => {
    const all = JSON.stringify((await AuditEvent.findAll({ where: { workspace_id: ws.id } })).map(e => e.payload));
    for (const [region, revenue] of res.body.result.rows) {
      expect(all).not.toContain(String(revenue));
      expect(all).not.toContain(`"${region}"`);
    }
    expect(all).not.toMatch(/encrypted_password|db_password|"password"|v2:[0-9a-f]{24}:|eyJ/);
  });

  test('a corrected query records GENERATED → VALIDATED(FIXABLE) → CORRECTED → VALIDATED(APPROVED)', async () => {
    const good = 'SELECT SUM(total) AS revenue FROM orders LIMIT 1000';
    aiPipeline.callAIPipeline.mockResolvedValue(correctedResponse('SELECT SUM(revenue) FROM orders', good));
    const r = await ask(editor, 'total revenue');
    expect(r.body.status).toBe('EXECUTED');
    expect(r.body.sql).toBe(good);
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED',
      'CORRECTED', 'VALIDATED', 'EXECUTED']);
    expect(evs.filter(e => e.event_type === 'VALIDATED').map(e => e.payload.status)).toEqual(['FIXABLE', 'APPROVED']);
    expect(r.body.attempts.map(a => a.status)).toEqual(['FIXABLE', 'APPROVED']);
  });

  test('a response without stages still yields a complete chain', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue({
      status: 'APPROVED', sql_query: 'SELECT 1 AS one LIMIT 1000', intent: { intent: 'LOOKUP' },
      plan: { tables: [] }, attempts: [{ attempt: 1, sql: 'SELECT 1 AS one', status: 'APPROVED', errors: [] }],
    });
    const r = await ask(editor, 'one');
    expect(r.body.status).toBe('EXECUTED');
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'EXECUTED']);
    expect(evs[4].payload).toMatchObject({ status: 'APPROVED', sql: 'SELECT 1 AS one LIMIT 1000' });
  });
});

// ── Blocked / clarify / failed / AI down ─────────────────────────────────────
describe('non-executed outcomes', () => {
  test('an explicit write request blocked before generation retains a SECURITY trace', async () => {
    const reason = 'DataSphere supports read-only analysis.';
    aiPipeline.callAIPipeline.mockResolvedValue({
      status: 'BLOCKED', intent: { intent: 'WRITE', confidence: 1 },
      sql_query: null, attempts: [], validation: { status: 'BLOCKED', errors: [reason], trace: [] },
      stages: [
        { stage: 'INTENT', payload: { intent: 'WRITE', confidence: 1 } },
        { stage: 'BLOCKED', payload: { sql: null, errors: [reason], source: 'request' } },
      ],
    });
    const r = await ask(editor, 'delete all cancelled orders');
    expect(r.body).toMatchObject({ status: 'BLOCKED', sql: null, attempts: [] });
    expect(r.body.result).toBeUndefined();
    const events = await eventsOf(r.body.trace_id);
    expect(events.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'BLOCKED']);
    expect(events.at(-1)).toMatchObject({ severity: 'SECURITY' });
  });

  test('a failed QUESTION audit write prevents inference and execution', async () => {
    const spy = jest.spyOn(audit, 'record').mockResolvedValueOnce(null);
    try {
      const r = await ask(editor, 'how many orders');
      expect(r.status).toBe(503);
      expect(r.body.status).toBe('ERROR');
      expect(r.body.message).toMatch(/audit trail/);
      expect(r.body.result).toBeUndefined();
      expect(aiPipeline.callAIPipeline).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test('a blocked question writes a SECURITY BLOCKED event and executes nothing', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(blockedResponse("DELETE FROM orders WHERE status = 'cancelled'"));
    const r = await ask(editor, 'delete all cancelled orders');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('BLOCKED');
    expect(r.body.message).toMatch(/^Blocked for safety/);
    expect(r.body.result).toBeUndefined();
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'BLOCKED']);
    const blocked = evs.find(e => e.event_type === 'BLOCKED');
    expect(blocked.severity).toBe('SECURITY');
    expect(blocked.payload).toMatchObject({ sql: "DELETE FROM orders WHERE status = 'cancelled'",
      errors: ['DELETE is not allowed (read-only)'] });
    expect(evs.some(e => e.event_type === 'EXECUTED' || e.event_type === 'EXEC_FAILED')).toBe(false);
  });

  test('CLARIFY writes a CLARIFY event', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(clarifyResponse('Which product attribute?'));
    const r = await ask(editor, 'revenue by product');
    expect(r.body).toMatchObject({ status: 'CLARIFY', clarify_message: 'Which product attribute?' });
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'CLARIFY']);
  });

  test('FAILED (3 attempts) writes PIPELINE_FAILED with WARN', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue(failedResponse());
    const r = await ask(editor, 'revenue');
    expect(r.body.status).toBe('FAILED');
    const last = (await eventsOf(r.body.trace_id)).at(-1);
    expect(last).toMatchObject({ event_type: 'PIPELINE_FAILED', severity: 'WARN' });
  });

  test('a pipeline ERROR writes PIPELINE_FAILED with ERROR, without leaking internals', async () => {
    aiPipeline.callAIPipeline.mockResolvedValue({ status: 'ERROR', error: 'SQL generation failed: CUDA OOM at 0xdead',
      stages: [], attempts: [] });
    const r = await ask(editor, 'revenue');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ERROR');
    expect(r.body.message).not.toMatch(/CUDA/);
    const last = (await eventsOf(r.body.trace_id)).at(-1);
    expect(last).toMatchObject({ event_type: 'PIPELINE_FAILED', severity: 'ERROR' });
  });

  test('AI service unreachable → 502 + PIPELINE_FAILED (ERROR)', async () => {
    aiPipeline.callAIPipeline.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const r = await ask(editor, 'revenue');
    expect(r.status).toBe(502);
    expect(r.body).toMatchObject({ error: expect.stringMatching(/AI pipeline unavailable/), status: 'ERROR' });
    expect(r.body.message).toBe(r.body.error);              // the chat renders `message`
    const evs = await eventsOf(r.body.trace_id);
    expect(evs.map(e => [e.event_type, e.severity])).toEqual([['QUESTION', 'INFO'], ['PIPELINE_FAILED', 'ERROR']]);
  });

  test('an empty question is rejected before any event is written', async () => {
    const before = await AuditEvent.count();
    const r = await ask(editor, '   ');
    expect(r.status).toBe(422);
    expect(await AuditEvent.count()).toBe(before);
  });
});

// ── Security events ─────────────────────────────────────────────────────────
describe('security events', () => {
  const latest = (where) => AuditEvent.findOne({ where, order: [['id', 'DESC']] });

  test('register → WORKSPACE_CREATED; login → LOGIN_SUCCESS', async () => {
    const email = `audit-reg-${Date.now()}@example.com`;
    const reg = await request(app).post('/api/auth/register').send({ name: 'Reg', email, password: 'longenough1' });
    expect(reg.status).toBe(201);
    const created = await latest({ event_type: 'WORKSPACE_CREATED', user_id: reg.body.user.id });
    expect(created).toMatchObject({ workspace_id: reg.body.user.workspace_id, severity: 'INFO' });
    expect(JSON.stringify(created.payload)).not.toMatch(/longenough1/);

    const login = await request(app).post('/api/auth/login').send({ email, password: 'longenough1' });
    expect(login.status).toBe(200);
    const ok = await latest({ event_type: 'LOGIN_SUCCESS', user_id: reg.body.user.id });
    expect(ok.payload).toEqual({ email });
  });

  test('5 bad passwords → 5 LOGIN_FAILED (SECURITY) + LOCKOUT, each with its own trace id', async () => {
    const victim = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
    for (let i = 0; i < 5; i++) {
      await request(app).post('/api/auth/login').send({ email: victim.email, password: 'wrong-password!' });
    }
    const failed = await AuditEvent.findAll({ where: { event_type: 'LOGIN_FAILED', user_id: victim.id } });
    expect(failed).toHaveLength(5);
    expect(failed.every(e => e.severity === 'SECURITY')).toBe(true);
    expect(new Set(failed.map(e => e.trace_id)).size).toBe(5);
    expect(JSON.stringify(failed.map(e => e.payload))).not.toMatch(/wrong-password/);
    const lock = await latest({ event_type: 'LOCKOUT', user_id: victim.id });
    expect(lock).toMatchObject({ severity: 'SECURITY', workspace_id: ws.id });
    expect(lock.payload).toMatchObject({ attempts: 5, locked_until: expect.any(String) });

    // a login while locked is recorded too
    await request(app).post('/api/auth/login').send({ email: victim.email, password: PASSWORD });
    expect((await latest({ event_type: 'LOGIN_FAILED', user_id: victim.id })).payload.reason).toBe('locked');
  });

  test('user management: USER_CREATED, ROLE_CHANGED (SECURITY), USER_STATUS_CHANGED, USER_DELETED (SECURITY)', async () => {
    const h = authHeader(admin);
    const created = await request(app).post('/api/users').set(h)
      .send({ name: 'Target', email: `target-${Date.now()}@example.com`, password: 'longenough1', role: 'ROLE_VIEWER' });
    const id = created.body.user.id;
    await request(app).patch(`/api/users/${id}/role`).set(h).send({ role: 'ROLE_EDITOR' });
    await request(app).patch(`/api/users/${id}/status`).set(h).send({ status: 'SUSPENDED' });
    await request(app).delete(`/api/users/${id}`).set(h);

    const evs = await AuditEvent.findAll({
      where: sequelize.where(sequelize.json('payload.target_user_id'), id), order: [['id', 'ASC']] });
    expect(evs.map(e => [e.event_type, e.severity])).toEqual([
      ['USER_CREATED', 'INFO'], ['ROLE_CHANGED', 'SECURITY'], ['USER_STATUS_CHANGED', 'INFO'], ['USER_DELETED', 'SECURITY'],
    ]);
    expect(evs.every(e => e.user_id === admin.id)).toBe(true);           // the acting admin
    expect(evs[1].payload).toMatchObject({ from: 'ROLE_VIEWER', to: 'ROLE_EDITOR' });
    expect(evs[2].payload).toMatchObject({ from: 'ACTIVE', to: 'SUSPENDED' });
    expect(JSON.stringify(evs.map(e => e.payload))).not.toMatch(/longenough1|password/);
  });

  test('connections: CREATED / UPDATED / DELETED are SECURITY, SCHEMA_REFRESHED is INFO; no password', async () => {
    const h = authHeader(admin);
    const body = { connection_name: 'audited', host: DEMO.host, port: DEMO.port, database_name: DEMO.database,
      db_username: DEMO.readonly.user, db_password: DEMO.readonly.password, ssl: false };
    const created = await request(app).post('/api/connections').set(h).send(body);
    expect(created.status).toBe(201);
    const id = created.body.connection.id;
    await request(app).put(`/api/connections/${id}`).set(h).send({ ...body, connection_name: 'audited-2', db_password: undefined });
    await request(app).post(`/api/connections/${id}/refresh`).set(h);
    await request(app).delete(`/api/connections/${id}`).set(h);

    const evs = await AuditEvent.findAll({ where: { connection_id: id }, order: [['id', 'ASC']] });
    expect(evs.map(e => [e.event_type, e.severity])).toEqual([
      ['CONNECTION_CREATED', 'SECURITY'], ['CONNECTION_UPDATED', 'SECURITY'],
      ['SCHEMA_REFRESHED', 'INFO'], ['CONNECTION_DELETED', 'SECURITY'],
    ]);
    expect(evs[1].payload).toMatchObject({ changed_fields: ['connection_name'], password_changed: false });
    expect(evs[2].payload).toMatchObject({ changed: false });
    expect(new Set(evs.map(e => e.trace_id)).size).toBe(4);
    const json = JSON.stringify(evs.map(e => e.payload));
    expect(json).not.toContain(DEMO.readonly.password);
    expect(json).not.toMatch(/encrypted|db_password/);
  });
});

// ── audit.service unit ──────────────────────────────────────────────────────
describe('audit.service', () => {
  test('payload redaction drops secret keys and row data, masks secrets in strings', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoiMSJ9.abcdefghijklmnop';
    const clean = audit.sanitizePayload({
      password: 'p', db_password: 'p', encrypted_password: 'v2:..', encrypted_uri: 'x', token: jwt,
      uri: 'postgres://u:p@h/db', connectionString: 'postgresql://u:p@h/db', rows: [[1, 2]], result: { rows: [] },
      nested: { password_hash: 'h', note: `Bearer ${jwt}`, dsn: 'postgresql://admin:S3cret@db.example.com:5432/x' },
      sql: 'SELECT 1', ok: true,
    });
    expect(clean).toEqual({
      nested: { note: 'Bearer [REDACTED]', dsn: 'postgresql://[REDACTED]@db.example.com:5432/x' },
      sql: 'SELECT 1', ok: true,
    });
  });

  test('sql / previous_sql are stored verbatim: no masking, no truncation (they are what executes)', () => {
    const long = `SELECT 1 /* ${'y'.repeat(25000)} */`;
    const clean = audit.sanitizePayload({
      sql: "SELECT 'pwd=1', 'postgres://u:p@h/db'", previous_sql: long,
      note: 'pwd=1', other: 'z'.repeat(25000), nested: { sql: 'password=abc' },
    });
    expect(clean.sql).toBe("SELECT 'pwd=1', 'postgres://u:p@h/db'");
    expect(clean.previous_sql).toBe(long);
    expect(clean.note).toBe('pwd=[REDACTED]');                       // everything else still redacted
    expect(clean.other).toMatch(/…\[truncated\]$/);
    expect(clean.nested.sql).toBe('password=abc');
    // secret KEYS are still dropped, whatever the sql exemption
    expect(audit.sanitizePayload({ sql: 'x', password: 'p' })).toEqual({ sql: 'x' });
  });

  test('default severities follow the contract', () => {
    const sev = audit.defaultSeverity;
    expect(['BLOCKED', 'LOGIN_FAILED', 'LOCKOUT', 'ROLE_CHANGED', 'USER_DELETED', 'CONNECTION_CREATED',
      'CONNECTION_UPDATED', 'CONNECTION_DELETED'].map(sev)).toEqual(Array(8).fill('SECURITY'));
    expect(sev('PIPELINE_FAILED')).toBe('ERROR');
    expect(sev('QUESTION')).toBe('INFO');
    expect(sev('EXECUTED')).toBe('INFO');
  });

  test('record() never throws: bad input resolves to null', async () => {
    await expect(audit.record({ workspaceId: ws.id, eventType: 'NOT_A_TYPE' })).resolves.toBeNull();
    await expect(audit.record({ eventType: 'QUESTION' })).resolves.toBeNull();
    await expect(audit.record({ workspaceId: '00000000-0000-4000-8000-000000000000', eventType: 'QUESTION' }))
      .resolves.toBeNull();                                                  // FK violation
  });
});

// ── Winston logger redaction ────────────────────────────────────────────────
describe('logger redaction', () => {
  test('passwords, postgres URIs, JWTs and Bearer tokens never reach the log', () => {
    const lines = [];
    const sink = new winston.transports.Stream({
      stream: new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } }),
    });
    const wasSilent = logger.silent;
    logger.silent = false;
    logger.add(sink);
    try {
      const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoiMSJ9.c2lnbmF0dXJlc2ln';
      logger.error('failed for postgres://admin:Sup3rS3cret@db.local:5432/x', {
        password: 'Sup3rS3cret', headers: { authorization: `Bearer ${jwt}` }, note: `token ${jwt}`,
        err: new Error('auth failed for postgresql://u:Sup3rS3cret@h/db'),
      });
    } finally {
      logger.remove(sink);
      logger.silent = wasSilent;
    }
    const out = lines.join('');
    expect(out).toContain('failed for postgres://[REDACTED]@db.local:5432/x');
    expect(out).not.toMatch(/Sup3rS3cret|eyJhbGci/);
    expect(JSON.parse(lines[0])).toMatchObject({ level: 'error', password: '[REDACTED]' });
  });

  test('redactString / redactValue', () => {
    expect(redactString('host=x password=abc user=y')).toBe('host=x password=[REDACTED] user=y');
    expect(redactValue({ a: { secret: 's', b: [{ api_key: 'k' }] } }))
      .toEqual({ a: { secret: '[REDACTED]', b: [{ api_key: '[REDACTED]' }] } });
    const circ = { x: 1 }; circ.self = circ;
    expect(redactValue(circ)).toEqual({ x: 1, self: '[Circular]' });
  });
});
