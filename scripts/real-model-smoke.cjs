// One actual Qwen + LoRA question over Express -> FastAPI -> PostgreSQL.
// Offline cached weights only. This is a semantic smoke check, not a benchmark.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const dir = process.env.DATASPHERE_EVIDENCE_DIR;
const started = new Date();
let child, server, closeAll;
const report = { boundary: 'Express HTTP -> FastAPI HTTP -> actual Qwen2.5-Coder-1.5B-Instruct + checkpoint-875 LoRA -> validator -> disposable PostgreSQL',
  started_at: started.toISOString(), external_fallback: 'off', offline: true, question: 'How many customers are there?' };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  const file = process.env.DATASPHERE_TEST_RESOURCE_FILE;
  assert.ok(file && dir, 'Isolated resource manifest and evidence directory required');
  const state = JSON.parse(fs.readFileSync(file));
  await require('./test-run.cjs').assertOwned(state, path.dirname(file));
  const adapter = path.join(root, 'ai-pipeline/output/checkpoint-875');
  const hub = process.env.HF_HUB_CACHE || path.join(os.homedir(), '.cache/huggingface/hub');
  const snapshots = path.join(hub, 'models--Qwen--Qwen2.5-Coder-1.5B-Instruct/snapshots');
  const snapshot = fs.existsSync(snapshots) && fs.readdirSync(snapshots).find(name => fs.existsSync(path.join(snapshots, name, 'model.safetensors')));
  if (!fs.existsSync(path.join(adapter, 'adapter_model.safetensors')) || !snapshot) {
    report.status = 'NOT RUN'; report.blocker = 'Existing cached base model.safetensors and/or checkpoint-875 adapter missing'; return;
  }
  report.available_memory_bytes = os.freemem();
  if (os.freemem() < 8 * 1024 ** 3) { report.status = 'NOT RUN'; report.blocker = 'Less than 8 GiB available RAM for actual CPU model load'; return; }
  const fd = fs.openSync(path.join(dir, 'model-preflight.log'), 'wx');
  const preflight = spawnSync(state.python, ['-c', 'import torch, transformers, peft; print(torch.__version__, transformers.__version__, peft.__version__)'],
    { windowsHide: true, stdio: ['ignore', fd, fd], env: process.env });
  fs.closeSync(fd);
  if (preflight.status !== 0) { report.status = 'NOT RUN'; report.blocker = 'Existing Python environment cannot import torch/transformers/peft; see model-preflight.log'; return; }
  report.base_snapshot = snapshot;
  report.adapter = 'checkpoint-875';
  const log = fs.openSync(path.join(dir, 'fastapi.log'), 'wx');
  child = spawn(state.python, ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(state.aiPort)], {
    cwd: path.join(root, 'ai-pipeline'), windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, MODEL_PRELOAD: 'true', LLM_FALLBACK: 'off', OPENAI_API_KEY: '',
      HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', MODEL_DEVICE: 'cpu', MODEL_DTYPE: 'bfloat16',
      BASE_MODEL_NAME: path.join(snapshots, snapshot), ADAPTER_PATH: adapter, TORCH_THREADS: '4', MAX_NEW_TOKENS: '128',
      API_SECRET_KEY: 'test-service-key', INTERNAL_SERVICE_KEY: '' },
  });
  fs.closeSync(log);
  let launchError;
  child.on('error', error => { launchError = error; });
  const url = `http://127.0.0.1:${state.aiPort}`;
  const deadline = Date.now() + 180000;
  let health;
  while (Date.now() < deadline && child.exitCode === null && !launchError) {
    try {
      const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) { health = await r.json(); if (health.model_loaded || health.model_error) break; }
    } catch { /* condition-based startup polling */ }
    await pause(500);
  }
  assert.ok(!launchError, launchError?.message);
  assert.equal(health?.model_loaded, true, 'Actual local model must load; see fastapi.log');
  assert.equal(health.llm_fallback, 'off');
  report.model = { loaded: true, device: health.device, dtype: health.dtype, load_seconds: health.load_seconds };
  require('../backend/tests/setup/env');
  process.env.AI_SERVICE_URL = url;
  const fixtures = require('../backend/tests/helpers/fixtures'); closeAll = fixtures.closeAll;
  const { sequelize, seedRoles } = require('../backend/src/config/database');
  await require('../backend/src/migrator').runMigrations(sequelize, { logger: null }); await seedRoles();
  const admin = await fixtures.createUser();
  const connection = await fixtures.createConnection({ workspace_id: admin.workspace_id, created_by: admin.id,
    overrides: { db_username: fixtures.DEMO.readonly.user, encrypted_password: require('../backend/src/services/encryption.service').encrypt(fixtures.DEMO.readonly.password) } });
  const { Client } = require('node:module').createRequire(path.join(root, 'backend/package.json'))('pg');
  const db = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'datasphere_ro', database: state.businessDb });
  await db.connect();
  try { report.expected_rows = [[Number((await db.query('SELECT count(*) AS n FROM customers')).rows[0].n)]]; }
  finally { await db.end(); }
  server = require('../backend/src/app').listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const backend = `http://127.0.0.1:${server.address().port}`;
  const requestStart = performance.now();
  const response = await fetch(`${backend}/api/ask`, { method: 'POST', headers: { ...fixtures.authHeader(admin), 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: report.question, connection_id: connection.id }), signal: AbortSignal.timeout(200000) });
  const body = await response.json();
  report.http_status = response.status; report.response_status = body.status; report.trace_id = body.trace_id;
  report.elapsed_ms = Math.round(performance.now() - requestStart);
  report.rows = body.result?.rows; report.sql = body.sql; report.external_calls = body.external_calls ?? null;
  const trace = await fetch(`${backend}/api/audit/trace/${body.trace_id}`, { headers: fixtures.authHeader(admin) });
  const events = (await trace.json()).events || [];
  report.events = events.map(e => ({ event_type: e.event_type, trace_id: e.trace_id }));
  assert.equal(response.status, 200); assert.equal(body.status, 'EXECUTED');
  assert.deepEqual(body.result.rows, report.expected_rows);
  assert.ok(events.some(e => e.event_type === 'VALIDATED') && events.some(e => e.event_type === 'EXECUTED'));
  assert.ok(events.every(e => e.trace_id === body.trace_id));
  report.status = 'PASSED';
}
(async () => {
  try { await main(); } catch (error) { report.status = 'FAILED'; report.error = error.message; process.exitCode = 1; }
  finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (closeAll) await closeAll();
    if (child?.pid && child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); }
    }
    report.completed_at = new Date().toISOString();
    fs.writeFileSync(path.join(dir, 'real-model.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  }
})();
