/**
 * Admin audit-log API (plan 6.5): list with filters + pagination + user name,
 * the trace endpoint (one question's journey, id order), the CSV export
 * (escaping, attachment header), workspace scoping and Admin-only access.
 */
const request = require('supertest');
const app     = require('../src/app');
const audit   = require('../src/services/audit.service');
const { sequelize } = require('../src/models');
const { csvCell } = require('../src/controllers/audit.controller');
const { resetData, createWorkspace, createUser, authHeader, closeAll } = require('./helpers/fixtures');

let ws, admin, editor, viewer, otherAdmin;
let traceA, traceB, otherTrace;

// Minimal RFC 4180 parser (quoted fields, doubled quotes, embedded newlines)
function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; }
    else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}


beforeAll(async () => {
  await resetData();
  ws     = await createWorkspace('Audit API Workspace');
  admin  = await createUser({ role: 'ROLE_ADMIN',  workspace: ws, name: 'Ada Admin' });
  editor = await createUser({ role: 'ROLE_EDITOR', workspace: ws, name: '=HYPERLINK("http://evil")' });
  viewer = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
  otherAdmin = await createUser({ role: 'ROLE_ADMIN' });

  traceA = audit.newTraceId();
  traceB = audit.newTraceId();
  const e = (eventType, extra = {}) => audit.record({ workspaceId: ws.id, userId: editor.id, eventType, ...extra });
  await e('QUESTION', { traceId: traceA, payload: { question: 'revenue, by "region"\nplease' } });
  await e('INTENT',   { traceId: traceA, payload: { intent: 'AGGREGATE' }, latencyMs: 5 });
  await e('VALIDATED', { traceId: traceA, payload: { status: 'APPROVED', sql: 'SELECT 1', errors: [], trace: [], attempt: 1 } });
  await e('EXECUTED', { traceId: traceA, payload: { row_count: 1, truncated: false, duration_ms: 3 }, latencyMs: 3 });
  await e('QUESTION', { traceId: traceB, payload: { question: 'delete everything' } });
  await e('BLOCKED',  { traceId: traceB, payload: { sql: 'DELETE FROM orders', errors: ['DELETE not allowed'] } });
  await audit.record({ workspaceId: ws.id, userId: admin.id, eventType: 'LOGIN_SUCCESS', payload: { email: 'a@x' } });
  await audit.record({ workspaceId: ws.id, userId: admin.id, eventType: 'ROLE_CHANGED',
    payload: { from: 'ROLE_VIEWER', to: 'ROLE_EDITOR' } });

  // An old event (for date filters) — inserted directly with a past timestamp
  await sequelize.query(
    `INSERT INTO "audit_events" ("trace_id", "workspace_id", "user_id", "event_type", "severity", "payload", "created_at")
     VALUES (gen_random_uuid(), '${ws.id}', '${admin.id}', 'LOGIN_FAILED', 'SECURITY', '{"reason":"bad_password"}',
             '2025-01-15T10:00:00Z')`);

  otherTrace = audit.newTraceId();
  await audit.record({ traceId: otherTrace, workspaceId: otherAdmin.workspace_id, userId: otherAdmin.id,
    eventType: 'QUESTION', payload: { question: 'other workspace' } });
});
afterAll(closeAll);

const get = (user, path) => request(app).get(path).set(authHeader(user));

describe('GET /api/audit', () => {
  test('lists the workspace\'s events, newest first, with user names and paging info', async () => {
    const res = await get(admin, '/api/audit');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 9, page: 1, limit: 50 });
    expect(res.body.events).toHaveLength(9);
    const first = res.body.events[0];
    expect(Object.keys(first).sort()).toEqual(['connection_id', 'created_at', 'event_type', 'id', 'latency_ms',
      'payload', 'severity', 'trace_id', 'user_id', 'user_name']);
    expect(first).toMatchObject({ event_type: 'ROLE_CHANGED', severity: 'SECURITY', user_name: 'Ada Admin' });
    expect(typeof first.id).toBe('number');
    expect(res.body.events.at(-1).event_type).toBe('LOGIN_FAILED');      // the 2025 event is oldest
    expect(res.body.events.some(ev => ev.trace_id === otherTrace)).toBe(false);
  });

  test.each([
    ['event_type',             '?event_type=QUESTION', 2],
    ['several event types',    '?event_type=QUESTION,blocked', 3],
    ['severity',               '?severity=SECURITY', 3],
    ['user_id',                () => `?user_id=${admin.id}`, 3],
    ['trace_id',               () => `?trace_id=${traceA}`, 4],
    ['from',                   '?from=2026-01-01', 8],
    ['to (whole day)',         '?to=2025-01-15', 1],
    ['from + to',              '?from=2025-01-01T00:00:00Z&to=2025-02-01T00:00:00Z', 1],
    ['combined',               () => `?severity=SECURITY&user_id=${editor.id}`, 1],
  ])('filter: %s', async (_label, qs, expected) => {
    const res = await get(admin, `/api/audit${typeof qs === 'function' ? qs() : qs}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(expected);
    expect(res.body.events).toHaveLength(expected);
  });

  test('pagination', async () => {
    const p1 = await get(admin, '/api/audit?limit=4&page=1');
    const p3 = await get(admin, '/api/audit?limit=4&page=3');
    expect(p1.body).toMatchObject({ total: 9, page: 1, limit: 4 });
    expect(p1.body.events).toHaveLength(4);
    expect(p3.body.events).toHaveLength(1);
    const big = await get(admin, '/api/audit?limit=100000');
    expect(big.body.limit).toBe(200);
  });

  test.each([
    ['?severity=CRITICAL'], ['?event_type=DROP'], ['?user_id=nope'], ['?trace_id=123'], ['?from=yesterday-ish'],
  ])('bad filter %s → 400', async (qs) => {
    const res = await get(admin, `/api/audit${qs}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
  });
});

describe('GET /api/audit/trace/:traceId', () => {
  test('the full journey of one question, in write order', async () => {
    const res = await get(admin, `/api/audit/trace/${traceA}`);
    expect(res.status).toBe(200);
    expect(res.body.events.map(e => e.event_type)).toEqual(['QUESTION', 'INTENT', 'VALIDATED', 'EXECUTED']);
    const ids = res.body.events.map(e => e.id);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    expect(res.body.events[0].user_name).toBe('=HYPERLINK("http://evil")');
  });

  test('the blocked trace shows the SECURITY event', async () => {
    const res = await get(admin, `/api/audit/trace/${traceB}`);
    expect(res.body.events.map(e => [e.event_type, e.severity])).toEqual([['QUESTION', 'INFO'], ['BLOCKED', 'SECURITY']]);
  });

  test('another workspace\'s trace, an unknown or a malformed id → 404', async () => {
    expect((await get(admin, `/api/audit/trace/${otherTrace}`)).status).toBe(404);
    expect((await get(admin, '/api/audit/trace/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await get(admin, '/api/audit/trace/not-a-uuid')).status).toBe(404);
  });
});

describe('GET /api/audit/export.csv', () => {
  test('a CSV attachment with header, escaping and the same filters', async () => {
    const res = await get(admin, `/api/audit/export.csv?trace_id=${traceA}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="audit-log-[\d-]+\.csv"$/);
    const rows = parseCsv(res.text);
    expect(rows[0]).toEqual(['id', 'created_at', 'trace_id', 'event_type', 'severity', 'user_id', 'user_name',
      'connection_id', 'latency_ms', 'payload']);
    expect(rows).toHaveLength(5);
    const question = rows.find(r => r[3] === 'QUESTION');
    expect(JSON.parse(question[9])).toEqual({ question: 'revenue, by "region"\nplease' });  // round-trips
    expect(question[6]).toBe('\'=HYPERLINK("http://evil")');                                // formula guarded
    expect(question[2]).toBe(traceA);
  });

  test('the export is workspace-scoped', async () => {
    const res = await get(admin, '/api/audit/export.csv');
    expect(parseCsv(res.text)).toHaveLength(1 + 9);
    expect(res.text).not.toContain(otherTrace);
  });

  test('csvCell quoting rules', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell('-1+2')).toBe('\'-1+2');
    expect(csvCell('@SUM(A1)')).toBe('\'@SUM(A1)');
    expect(csvCell(null)).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
});

describe('Admin only', () => {
  test.each([
    ['/api/audit'], ['/api/audit/export.csv'], [() => `/api/audit/trace/${traceA}`],
  ])('Editor and Viewer get 403 on %s', async (p) => {
    const path = typeof p === 'function' ? p() : p;
    for (const user of [editor, viewer]) {
      const res = await get(user, path);
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/audit:view/);
    }
  });

  test('no token → 401', async () => {
    expect((await request(app).get('/api/audit')).status).toBe(401);
  });
});
