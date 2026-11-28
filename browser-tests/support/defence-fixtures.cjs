// Shared fixtures only for the additional defence UI scenarios.
const { test: base, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { assertOwned } = require('../../scripts/test-run.cjs');
const { Client } = createRequire(path.resolve(__dirname, '../../backend/package.json'))('pg');
const manifest = process.env.DATASPHERE_TEST_RESOURCE_FILE;
if (!manifest) throw new Error('Use scripts/defence-tests.cjs with an active disposable run');
const state = JSON.parse(fs.readFileSync(manifest));
const api = `http://127.0.0.1:${state.backendPort}/api`;
const password = 'DefenceTest123!';
const headers = session => ({ Authorization: `Bearer ${session.token}` });
async function sql(query, values = [], database = state.systemDb) {
  const client = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database });
  await client.connect();
  try { return (await client.query(query, values)).rows; } finally { await client.end(); }
}
async function login(request, email) {
  const response = await request.post(`${api}/auth/login`, { data: { email, password } });
  expect(response.status()).toBe(200); return response.json();
}
async function useSession(page, session, route) {
  await page.goto('/login');
  await page.evaluate(({ token, user }) => {
    localStorage.setItem('ds_token', token); localStorage.setItem('ds_user', JSON.stringify(user));
  }, session);
  await page.goto(route);
}
async function createConnection(request, admin) {
  const response = await request.post(`${api}/connections`, { headers: headers(admin), data: {
    connection_name: 'Defence data source', host: '127.0.0.1', port: state.pgPort,
    database_name: state.businessDb, db_username: 'datasphere_ro', db_password: 'datasphere_ro_demo', ssl: false,
  } });
  expect(response.status()).toBe(201); return (await response.json()).connection;
}
async function ask(page) {
  await expect(page.getByTestId('model-readiness')).toContainText('ready');
  await page.getByRole('textbox', { name: 'Question', exact: true }).fill('How many customers are there?');
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/ask') && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^Ask\b/ }).click(),
  ]);
  expect(response.status()).toBe(200);
  const body = await response.json(); expect(body.status).toBe('EXECUTED'); return body;
}
async function screenshot(page, info, name) {
  const file = info.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path: file, contentType: 'image/png' });
}
async function noOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}
const test = base.extend({
  diagnostics: [async ({ page }, use, info) => {
    const pageErrors = [], failedResponses = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) failedResponses.push({ path: new URL(response.url()).pathname, status: response.status() });
    });
    await use();
    await info.attach('diagnostics', { body: JSON.stringify({ pageErrors, failedResponses }, null, 2), contentType: 'application/json' });
    expect(pageErrors, 'no uncaught browser exceptions').toEqual([]);
  }, { auto: true }],
  workspace: async ({ request }, use) => {
    await assertOwned(state, path.dirname(manifest));
    await sql(`BEGIN; ALTER TABLE audit_events DISABLE TRIGGER audit_no_truncate;
      TRUNCATE audit_events, saved_insights, schema_cache, database_connections, users, workspaces RESTART IDENTITY CASCADE;
      ALTER TABLE audit_events ENABLE TRIGGER audit_no_truncate; COMMIT;`);
    const response = await request.post(`${api}/auth/register`, { data: {
      name: 'Defence Admin', email: 'admin@defence.test', password,
    } });
    expect(response.status()).toBe(201); const admin = await response.json();
    await use({ admin });
  },
});
module.exports = { test, expect, fs, path, state, api, password, headers, sql, login, useSession, createConnection, ask, screenshot, noOverflow };
