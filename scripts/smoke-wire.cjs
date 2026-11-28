// Real Express -> HTTP -> FastAPI -> PostgreSQL audit smoke check. No model,
// service mocks, schema mocks, production DB resets, or external inference.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve, isAbsolute } = require('node:path');
const net = require('node:net');
const { createRequire } = require('node:module');

const root = resolve(__dirname, '..');
const backendRequire = createRequire(join(root, 'backend', 'package.json'));
require('../backend/tests/setup/env');
assert.match(process.env.SYSTEM_DB_NAME, /test/i, 'Use a disposable test database.');
const { sequelize, seedRoles } = require('../backend/src/config/database');
const { runMigrations } = require('../backend/src/migrator');
const { createWorkspace, createUser, createConnection, authHeader, closeAll, DEMO } = require('../backend/tests/helpers/fixtures');
const { encrypt } = require('../backend/src/services/encryption.service');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
const started = new Date().toISOString();
const evidence = process.env.DATASPHERE_EVIDENCE_DIR || join(root, 'artifacts', `wire-${Date.now()}`);
let child;

async function main() {
  const configured = process.env.DATASPHERE_TEST_PYTHON;
  const python = configured ? (isAbsolute(configured) ? configured : resolve(root, configured))
    : [join(root, 'ai-pipeline', 'venv', 'Scripts', 'python.exe'),
       join(root, 'ai-pipeline', 'venv', 'bin', 'python')].find(existsSync);
  assert.ok(python && existsSync(python), 'Install the AI virtual environment first.');
  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  process.env.AI_SERVICE_URL = `http://127.0.0.1:${port}`;
  child = spawn(python, ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: join(root, 'ai-pipeline'), stdio: 'ignore', windowsHide: true,
    env: { ...process.env, MODEL_PRELOAD: 'false', API_SECRET_KEY: process.env.AI_SERVICE_SECRET,
      INTERNAL_SERVICE_KEY: '', LLM_FALLBACK: 'off', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' },
  });
  let launchError;
  child.on('error', error => { launchError = error; });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (launchError || child.exitCode !== null) break;
    try {
      const response = await fetch(`${process.env.AI_SERVICE_URL}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) { ready = true; break; }
    } catch { /* wait for imports/startup */ }
    await sleep(500);
  }
  assert.ok(ready, 'Temporary FastAPI startup failed; check Python and requirements.txt.');
  await require('../backend/tests/setup/assertDisposable')(sequelize);
  await runMigrations(sequelize, { logger: null });
  await seedRoles();
  const ws = await createWorkspace('Wire smoke (disposable test data)');
  const admin = await createUser({ role: 'ROLE_ADMIN', workspace: ws });
  const editor = await createUser({ role: 'ROLE_EDITOR', workspace: ws });
  const viewer = await createUser({ role: 'ROLE_VIEWER', workspace: ws });
  const outsider = await createUser({ role: 'ROLE_ADMIN' });
  const conn = await createConnection({ workspace_id: ws.id, created_by: admin.id,
    overrides: { db_username: DEMO.readonly.user, encrypted_password: encrypt(DEMO.readonly.password) } });
  const request = backendRequire('supertest');
  const app = require('../backend/src/app');
  const ask = (user, question) => request(app).post('/api/ask').set(authHeader(user))
    .send({ question, connection_id: conn.id });
  const connections = await request(app).get('/api/connections').set(authHeader(editor));
  assert.equal(connections.status, 200);
  assert.ok(connections.body.connections.some(c => c.id === conn.id));
  results.push({ check: 'Editor sees Admin connection', passed: true });
  const denied = await request(app).get(`/api/connections/${conn.id}/schema`).set(authHeader(outsider));
  assert.equal(denied.status, 404);
  results.push({ check: 'Foreign workspace receives 404', passed: true });
  const blocked = await ask(editor, 'delete all cancelled orders');
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.status, 'BLOCKED');
  assert.deepEqual(blocked.body.attempts, []);
  assert.equal(blocked.body.result, undefined);
  results.push({ check: 'Real HTTP pipeline blocks write before inference', passed: true });
  const trace = await request(app).get(`/api/audit/trace/${blocked.body.trace_id}`).set(authHeader(admin));
  assert.equal(trace.status, 200);
  assert.deepEqual(trace.body.events.map(e => e.event_type), ['QUESTION', 'INTENT', 'BLOCKED']);
  assert.ok(trace.body.events.every(e => e.trace_id === blocked.body.trace_id));
  assert.equal(trace.body.events.at(-1).severity, 'SECURITY');
  results.push({ check: 'One real SECURITY trace across both services', passed: true });
  const clarify = await ask(editor, 'show name');
  assert.equal(clarify.body.status, 'CLARIFY');
  assert.deepEqual(clarify.body.attempts, []);
  results.push({ check: 'Real schema ambiguity clarifies without inference', passed: true });
  assert.equal((await ask(viewer, 'monthly revenue')).status, 403);
  results.push({ check: 'Viewer cannot ask', passed: true });
  const health = await (await fetch(`${process.env.AI_SERVICE_URL}/health`)).json();
  assert.equal(health.model_loaded, false);
  assert.equal(health.llm_fallback, 'off');
  results.push({ check: 'No model or external inference loaded', passed: true });
}

(async () => {
  let error;
  try { await main(); }
  catch (failure) { error = failure; console.error(failure.message); }
  finally {
    if (child && child.exitCode === null && child.pid) {
      // Kill only the process tree this command started (Windows venv launchers
      // spawn the actual interpreter as a child).
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else { child.kill('SIGTERM'); }
    }
    await closeAll();
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, 'wire-smoke.json'), JSON.stringify({
      started_at: started, completed_at: new Date().toISOString(), passed: !error, results,
    }, null, 2) + '\n');
    console.table(results);
    process.exitCode = error ? 1 : 0;
  }
})();
