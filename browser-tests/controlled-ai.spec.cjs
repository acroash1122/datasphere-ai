// Browser integration with controlled AI. Auth, RBAC, storage and SQL are real.
const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { assertOwned } = require('../scripts/test-run.cjs');
const { Client } = createRequire(path.resolve(__dirname, '../backend/package.json'))('pg');
const resourceFile = process.env.DATASPHERE_TEST_RESOURCE_FILE;
const state = JSON.parse(fs.readFileSync(resourceFile));
const api = `http://127.0.0.1:${state.backendPort}/api`;
const password = 'BrowserTest123!';
const question = 'How many customers are there?';
const connection = { connection_name: 'Browser Demo', host: '127.0.0.1', port: state.pgPort,
  database_name: state.businessDb, db_username: 'datasphere_ro', db_password: 'datasphere_ro_demo', ssl: false };
const headers = session => ({ Authorization: `Bearer ${session.token}` });
async function sql(query, args = [], database = state.systemDb) {
  const c = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database });
  await c.connect();
  try { return (await c.query(query, args)).rows; } finally { await c.end(); }
}
async function register(request, email = 'admin@browser.test') {
  const r = await request.post(`${api}/auth/register`, { data: { name: 'Browser Admin', email, password } });
  expect(r.status()).toBe(201); return r.json();
}
async function login(request, email) {
  const r = await request.post(`${api}/auth/login`, { data: { email, password } });
  expect(r.status()).toBe(200); return r.json();
}
async function useSession(page, session, route = '/chat') {
  await page.goto('/login');
  await page.evaluate(({ token, user }) => {
    localStorage.setItem('ds_token', token); localStorage.setItem('ds_user', JSON.stringify(user));
  }, session);
  await page.goto(route);
}
async function createConnection(request, admin) {
  const r = await request.post(`${api}/connections`, { headers: headers(admin), data: connection });
  expect(r.status()).toBe(201); return (await r.json()).connection;
}
async function ask(page, text = question) {
  await expect(page.getByTestId('model-readiness')).toContainText('ready');
  await expect(page.getByRole('textbox', { name: 'Question', exact: true })).toBeEnabled();
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill(text);
  const [r] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/ask') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^Ask\b/ }).click(),
  ]);
  expect(r.status()).toBe(200); return r.json();
}
async function screenshot(page, info, name) {
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}
async function aiRuns(request) {
  const r = await request.get(`http://127.0.0.1:${state.aiPort}/__test/stats`, { headers: { 'x-service-key': 'test-service-key' } });
  expect(r.status()).toBe(200); return (await r.json()).runs;
}
const test = base.extend({
  diagnostics: [async ({ page }, use, info) => {
    const messages = [], failures = [], errors = [];
    const safePath = url => { try { return new URL(url).pathname; } catch { return 'invalid URL'; } };
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
    page.on('requestfailed', request => failures.push({ path: safePath(request.url()), error: request.failure()?.errorText }));
    page.on('response', response => {
      if (response.status() >= 400) failures.push({ path: safePath(response.url()), status: response.status() });
    });
    await use();
    await info.attach('browser-diagnostics', { body: JSON.stringify({ errors, messages, failures }, null, 2), contentType: 'application/json' });
    expect(errors, 'uncaught browser JavaScript errors').toEqual([]);
  }, { auto: true }],
  workspace: async ({ request }, use) => {
    await assertOwned(state, path.dirname(resourceFile));
    // Exactly the same reset as API fixtures, on the positively identified DB.
    await sql(`BEGIN;
      ALTER TABLE audit_events DISABLE TRIGGER audit_no_truncate;
      TRUNCATE audit_events, saved_insights, schema_cache, database_connections, users, workspaces RESTART IDENTITY CASCADE;
      ALTER TABLE audit_events ENABLE TRIGGER audit_no_truncate; COMMIT;`);
    const admin = await register(request);
    for (const [email, role] of [['analyst@browser.test', 'ROLE_EDITOR'], ['viewer@browser.test', 'ROLE_VIEWER']]) {
      const r = await request.post(`${api}/users`, { headers: headers(admin), data: { name: role, email, password, role } });
      expect(r.status()).toBe(201);
    }
    await use({ admin, analyst: await login(request, 'analyst@browser.test'), viewer: await login(request, 'viewer@browser.test') });
  },
});

test('Admin creates a PostgreSQL connection and opens the extracted schema', async ({ page, workspace }, info) => {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill('admin@browser.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/connections$/);
  await page.getByRole('button', { name: /new connection/i }).click();
  for (const [label, value] of Object.entries({ 'Connection Name': connection.connection_name, Host: connection.host,
    Port: String(connection.port), 'Database Name': connection.database_name, Username: connection.db_username, Password: connection.db_password })) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByRole('button', { name: /connect & extract schema/i }).click();
  await expect(page.getByTestId('create-success')).toContainText('Connected');
  await page.getByRole('link', { name: /view schema/i }).click();
  await expect(page).toHaveURL(/\/schema\//);
  await expect(page.getByTestId('schema-table')).toHaveCount(4);
  await screenshot(page, info, 'admin-schema');
});

test('Analyst sees correct chart/data, exports CSV and reopens a saved conversation without execution', async ({ page, request, workspace }, info) => {
  await createConnection(request, workspace.admin);
  await useSession(page, workspace.analyst);
  const response = await ask(page);
  expect(response.status).toBe('EXECUTED'); expect(response.history_saved).toBe(true);
  const [{ n }] = await sql('SELECT count(*)::int AS n FROM customers', [], state.businessDb);
  expect(response.result.rows).toEqual([[n]]);
  await expect(page.getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'kpi');
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await expect(page.getByRole('cell', { name: String(n), exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /export csv/i }).click();
  const csv = await download;
  expect(fs.readFileSync(await csv.path(), 'utf8')).toContain(String(n));
  await screenshot(page, info, 'analyst-result');
  const calls = await aiRuns(request);
  const before = await sql("SELECT count(*)::int AS n FROM audit_events WHERE event_type='EXECUTED'");
  const savedUrl = page.url();
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.goto(savedUrl);
  await expect(page.getByTestId('query-result')).toHaveAttribute('data-status', 'EXECUTED');
  expect(await aiRuns(request)).toBe(calls);
  expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE event_type='EXECUTED'")).toEqual(before);
});

test('clarification and blocked outcomes perform zero business-query executions', async ({ page, request, workspace }, info) => {
  await createConnection(request, workspace.admin);
  await useSession(page, workspace.analyst);
  const before = await sql('SELECT count(*)::int AS n FROM orders', [], state.businessDb);
  const pgLog = path.join(path.dirname(resourceFile), 'postgres.log');
  const logOffset = fs.statSync(pgLog).size;
  const clarify = await ask(page, 'show name'); expect(clarify.status).toBe('CLARIFY');
  await expect(page.getByTestId('clarify')).toContainText('Which name');
  const blocked = await ask(page, 'delete all cancelled orders'); expect(blocked.status).toBe('BLOCKED');
  await expect(page.getByTestId('blocked')).toContainText('Blocked for safety');
  expect(await sql("SELECT event_type FROM audit_events WHERE trace_id=ANY($1::uuid[]) AND event_type='EXECUTED'", [[clarify.trace_id, blocked.trace_id]])).toEqual([]);
  expect(await sql('SELECT count(*)::int AS n FROM orders', [], state.businessDb)).toEqual(before);
  for (const response of [clarify, blocked]) { expect(response.result).toBeUndefined(); expect(response.attempts).toEqual([]); }
  const statements = fs.readFileSync(pgLog).subarray(logOffset).toString('utf8').split('\n')
    .filter(line => line.includes(`datasphere_ro@${state.businessDb}`) && /(?:statement|execute .*):/.test(line));
  expect(statements).toEqual([]);
  await info.attach('zero-business-statements', { body: JSON.stringify({ logOffset, statements, traces: [clarify.trace_id, blocked.trace_id] }), contentType: 'application/json' });
});

test('Analyst pins an insight; Viewer reruns it with restricted controls and private history denied', async ({ page, request, workspace }, info) => {
  const conn = await createConnection(request, workspace.admin);
  await useSession(page, workspace.analyst);
  const answer = await ask(page);
  await page.getByRole('button', { name: /pin to insights/i }).click();
  await page.getByLabel('Title', { exact: true }).fill('Browser customer count');
  await page.getByRole('button', { name: /save insight/i }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await useSession(page, workspace.viewer, '/insights');
  const rerun = page.waitForResponse(r => /\/api\/queries\/[^/]+\/rerun$/.test(r.url()));
  await page.getByRole('link', { name: /open browser customer count/i }).click();
  const r = await rerun; expect(r.status()).toBe(200);
  const body = await r.json(); expect(body.status).toBe('EXECUTED'); expect(body.source_trace_id).toBe(answer.trace_id);
  await expect(page.getByTestId('chart-view')).toBeVisible();
  await expect(page.getByRole('button', { name: /run again/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /pin to insights/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /ai chat|audit log|manage users/i })).toHaveCount(0);
  await screenshot(page, info, 'viewer-insight');
  expect((await request.post(`${api}/ask`, { headers: headers(workspace.viewer), data: { question, connection_id: conn.id } })).status()).toBe(403);
  expect((await request.get(`${api}/conversations/${answer.conversation_id}`, { headers: headers(workspace.viewer) })).status()).toBe(403);
  expect((await request.post(`${api}/connections`, { headers: headers(workspace.viewer), data: connection })).status()).toBe(403);
  await page.goto('/chat'); await expect(page).toHaveURL(/\/insights$/);
});

test('authenticated foreign workspace cannot access connection, conversation, trace or insight', async ({ page, request, workspace }) => {
  const conn = await createConnection(request, workspace.admin);
  await useSession(page, workspace.analyst); const answer = await ask(page);
  const pin = await request.post(`${api}/insights`, { headers: headers(workspace.analyst), data: { title: 'Private workspace', trace_id: answer.trace_id, chart_config: { type: 'table' } } });
  expect(pin.status()).toBe(201); const insight = (await pin.json()).insight;
  const outsider = await register(request, 'outsider@browser.test');
  for (const endpoint of [`connections/${conn.id}/schema`, `conversations/${answer.conversation_id}`, `insights/${insight.id}`, `audit/trace/${answer.trace_id}`]) {
    expect((await request.get(`${api}/${endpoint}`, { headers: headers(outsider) })).status()).toBe(404);
  }
  expect((await request.post(`${api}/queries/${answer.trace_id}/rerun`, { headers: headers(outsider) })).status()).toBe(404);
  await useSession(page, outsider, `/schema/${conn.id}`);
  await expect(page.getByText(/connection not found/i)).toBeVisible();
});

test('invitation rendered through a local email transport is accepted once in the browser', async ({ page, request, workspace }) => {
  const email = 'invitee@browser.test';
  const r = await request.post(`${api}/invitations`, { headers: headers(workspace.admin), data: { name: 'Invited Analyst', email, role: 'ROLE_EDITOR' } });
  expect(r.status()).toBe(201);
  const messages = JSON.parse(fs.readFileSync(path.join(process.env.DATASPHERE_EVIDENCE_DIR, 'mailbox.json')));
  const token = messages.find(m => m.email === email).token;
  await page.goto(`/accept-invitation#token=${token}`);
  await expect(page.getByText(`Account email: ${email}`)).toBeVisible();
  await page.getByLabel('Create password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /accept invitation & activate account/i }).click();
  await expect(page).toHaveURL(/\/chat$/);
  const user = (await login(request, email)).user;
  expect(user.role).toBe('ROLE_EDITOR'); expect(user.workspace_id).toBe(workspace.admin.user.workspace_id);
  expect((await request.post(`${api}/auth/invitations/accept`, { data: { token, password } })).status()).toBe(400);
});

async function noPageOverflow(page) {
  const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(size.scroll, 'only the table region should scroll horizontally').toBeLessThanOrEqual(size.width + 1);
}

for (const width of [360, 768, 1440]) {
  test(`responsive ${width}px: schema, wide results, CSV, keyboard dialog and administration`, async ({ page, request, workspace }, info) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 900 });
    const conn = await createConnection(request, workspace.admin);
    await useSession(page, workspace.admin, `/schema/${conn.id}`);
    await expect(page.getByTestId('schema-table')).toHaveCount(4);
    await noPageOverflow(page);
    await screenshot(page, info, `schema-${width}`);
    if (width < 1024) {
      const trigger = page.getByRole('button', { name: 'Open navigation' });
      await trigger.focus(); await page.keyboard.press('Enter');
      const drawer = page.getByRole('dialog', { name: 'Navigation' });
      await expect(drawer).toBeVisible();
      expect(await drawer.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press('Escape'); await expect(trigger).toBeFocused();
    }
    await page.goto('/chat');
    const response = await ask(page, 'browser wide fixture');
    expect(response.status).toBe('EXECUTED'); expect(response.result.rows).toHaveLength(60);
    await page.getByRole('tab', { name: 'Data', exact: true }).click();
    const table = page.getByRole('region', { name: 'Query result table', exact: true });
    await expect(table.locator('tbody tr')).toHaveCount(50);
    await table.focus(); await page.keyboard.press('ArrowRight');
    await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    const focus = await table.evaluate(el => ({ style: getComputedStyle(el).outlineStyle, width: parseFloat(getComputedStyle(el).outlineWidth) }));
    expect(focus.style).not.toBe('none'); expect(focus.width).toBeGreaterThan(0);
    await noPageOverflow(page);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(table.locator('tbody tr')).toHaveCount(10);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /export csv/i }).click();
    const csv = fs.readFileSync(await (await download).path(), 'utf8').replace(/^\uFEFF/, '');
    expect(csv.trim().split(/\r?\n/)).toHaveLength(61);
    expect(csv).toContain('long_label');
    expect(csv).toContain(String(response.result.rows[59][1]));
    await screenshot(page, info, `wide-result-${width}`);
    const pin = page.getByRole('button', { name: /pin to insights/i });
    const pinTrigger = await pin.elementHandle();
    await pin.focus(); await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Pin to Saved Insights' });
    await expect(dialog.getByLabel('Title', { exact: true })).toBeFocused();
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    const save = dialog.getByRole('button', { name: 'Save insight', exact: true });
    await close.focus(); await page.keyboard.press('Shift+Tab'); await expect(save).toBeFocused();
    await page.keyboard.press('Tab'); await expect(close).toBeFocused();
    await noPageOverflow(page); await screenshot(page, info, `dialog-${width}`);
    await page.keyboard.press('Escape');
    // Cancellation changes the button's label to "Retry pin". Check the same
    // DOM trigger rather than assuming its accessible name stays unchanged.
    await expect(dialog).toHaveCount(0);
    await expect.soft.poll(() => pinTrigger.evaluate(el => el === document.activeElement),
      { message: 'Escape restores keyboard focus to the original pin trigger' }).toBe(true);
    await info.attach(`pin-cancel-${width}`, { body: JSON.stringify(await pinTrigger.evaluate(el => ({
      label: el.textContent, focused: el === document.activeElement, activeTag: document.activeElement?.tagName,
    }))), contentType: 'application/json' });
    for (const [route, heading] of [['/users', 'User Management'], ['/audit', 'Audit Log']]) {
      await page.goto(route); await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: route === '/users' ? 'Workspace members' : 'Audit events', exact: true }).getByRole('table')).toBeVisible();
      await noPageOverflow(page); await screenshot(page, info, `${route.slice(1)}-${width}`);
    }
  });
}

test('pending request prevents duplicate UI submission; service failure is saved without execution', async ({ page, request, workspace }) => {
  await createConnection(request, workspace.admin);
  await useSession(page, workspace.analyst);
  await expect(page.getByTestId('model-readiness')).toContainText('ready');
  const calls = await aiRuns(request);
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill('browser pending fixture');
  const answer = page.waitForResponse(r => r.url().endsWith('/api/ask') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /^Ask\b/ }).click();
  await expect(page.getByTestId('thinking')).toBeVisible();
  await expect(page.getByRole('button', { name: '...', exact: true })).toBeDisabled();
  expect((await (await answer).json()).status).toBe('EXECUTED');
  await expect(page.getByTestId('thinking')).toHaveCount(0);
  expect(await aiRuns(request)).toBe(calls + 1);
  const before = await sql("SELECT count(*)::int AS n FROM audit_events WHERE event_type='EXECUTED'");
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill('browser unavailable fixture');
  const failure = page.waitForResponse(r => r.url().endsWith('/api/ask') && r.request().method() === 'POST');
  await page.getByRole('button', { name: /^Ask\b/ }).click();
  const failed = await failure; expect(failed.status()).toBe(502);
  const body = await failed.json(); expect(body.status).toBe('ERROR'); expect(body.history_saved).toBe(true);
  await expect(page.getByText('AI pipeline unavailable. Try again shortly.')).toBeVisible();
  expect(await sql("SELECT count(*)::int AS n FROM audit_events WHERE event_type='EXECUTED'")).toEqual(before);
  const after = await aiRuns(request); await page.reload();
  await expect(page.getByText('AI pipeline unavailable. Try again shortly.')).toBeVisible();
  expect(await aiRuns(request)).toBe(after);
});

test('empty successful result has an honest message and no CSV export', async ({ page, request, workspace }, info) => {
  await createConnection(request, workspace.admin); await useSession(page, workspace.analyst);
  const response = await ask(page, 'browser empty fixture');
  expect(response.status).toBe('EXECUTED'); expect(response.result.rows).toEqual([]);
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await expect(page.getByText('The query ran successfully but returned no rows.')).toBeVisible();
  await expect(page.getByRole('button', { name: /export csv/i })).toHaveCount(0);
  await screenshot(page, info, 'empty-result');
});
