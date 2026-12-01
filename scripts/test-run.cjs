// Disposable local PostgreSQL cluster and append-only verification evidence.
// Never reads backend/.env. No pre-existing cluster/database is reset or stopped.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const req = createRequire(path.join(root, 'backend/package.json'));
const { Client } = req('pg');
const [action, directory, label = action] = process.argv.slice(2);
const npmCli = process.env.npm_execpath || [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
  path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find(fs.existsSync);
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

function fingerprint() {
  const files = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root }).stdout.toString().split('\0').filter(Boolean);
  const entries = [...new Set(files)].sort().filter(f => fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).isFile())
    .map(file => ({ file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') }));
  return { algorithm: 'SHA-256', files: entries, sha256: crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex') };
}
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
function run(dir, label, command, args, env = process.env, cwd = root) {
  const logfile = path.join(dir, `${label}.log`);
  if (fs.existsSync(logfile)) throw new Error(`Evidence already exists: ${logfile}. Use a new label/run.`);
  const start = new Date();
  const fd = fs.openSync(logfile, 'wx');
  const result = spawnSync(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const record = { command, args, cwd, started_at: start.toISOString(), completed_at: new Date().toISOString(),
    exit_code: result.status, signal: result.signal, error: result.error?.message, log: path.basename(logfile) };
  write(path.join(dir, `${label}.command.json`), record);
  console.log(`${label}: exit ${result.status} (${logfile})`);
  return result.status === 0 && !result.error;
}
function environment(state, dir) {
  return { ...process.env, NODE_ENV: 'test', TZ: 'UTC', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1',
    DATASPHERE_TEST_RUN_ID: state.id, DATASPHERE_TEST_RESOURCE_FILE: path.join(dir, 'resources.json'),
    DATASPHERE_TEST_PYTHON: state.python, TEST_DB_HOST: '127.0.0.1', TEST_DB_PORT: String(state.pgPort),
    TEST_DB_NAME: state.systemDb, TEST_DB_USER: 'postgres', TEST_DB_PASS: 'test-only',
    SYSTEM_DB_HOST: '127.0.0.1', SYSTEM_DB_PORT: String(state.pgPort), SYSTEM_DB_NAME: state.systemDb,
    SYSTEM_DB_USER: 'postgres', SYSTEM_DB_PASS: 'test-only',
    TEST_DEMO_DB_NAME: state.businessDb, TEST_DEMO_RO_USER: 'datasphere_ro', TEST_DEMO_RO_PASS: 'datasphere_ro_demo',
    DEMO_DB_HOST: '127.0.0.1', DEMO_DB_PORT: String(state.pgPort), DEMO_DB_NAME: state.businessDb,
    DEMO_DB_ADMIN_USER: 'postgres', DEMO_DB_ADMIN_PASS: 'test-only', DEMO_RO_PASSWORD: 'datasphere_ro_demo',
    EVAL_PG_DSN: `host=127.0.0.1 port=${state.pgPort} dbname=${state.businessDb} user=datasphere_ro`,
    JWT_SECRET: 'test-jwt-secret-not-for-production', JWT_EXPIRY: '60m',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    AI_SERVICE_SECRET: 'test-service-key', API_SECRET_KEY: 'test-service-key', INTERNAL_SERVICE_KEY: '',
    LLM_FALLBACK: 'off', MODEL_PRELOAD: 'false', OPENAI_API_KEY: '', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
    SMTP_HOST: '127.0.0.1', SMTP_PORT: '9', SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: 'test@browser.test',
    FRONTEND_URL: `http://127.0.0.1:${state.frontendPort}`, INVITATION_APP_URL: `http://127.0.0.1:${state.frontendPort}`,
    RATE_LIMIT_IN_TESTS: 'off', ALLOWED_DB_HOSTS: '', BLOCK_SUPERUSER_CONNECTIONS: 'false',
    LOG_TO_FILE: 'off', LOG_TESTS: 'off',
  };
}
async function assertOwned(state, dir) {
  if (path.resolve(state.cluster) !== path.join(dir, 'postgres') || !state.id || state.cleaned_at) throw new Error('Cluster ownership manifest invalid or already cleaned.');
  const client = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database: state.systemDb });
  await client.connect();
  try {
    const { rows: [row] } = await client.query("SELECT current_setting('data_directory') AS dir, shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()");
    if (path.resolve(row.dir) !== path.resolve(state.cluster) || row.marker !== `datasphere-test:${state.id}`) throw new Error('Connected database/cluster does not belong to this run.');
  } finally { await client.end(); }
}
async function main() {
  if (action === 'setup') {
    const id = new Date().toISOString().replace(/[-:.]/g, '') + '-' + crypto.randomBytes(3).toString('hex');
    const dir = path.join(root, 'artifacts', 'automated', id);
    fs.mkdirSync(dir, { recursive: true });
    const pgBin = process.env.DATASPHERE_PG_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '/usr/lib/postgresql/18/bin');
    const state = { id, created_at: new Date().toISOString(), cluster: path.join(dir, 'postgres'), pgBin,
      pgPort: await freePort(), frontendPort: await freePort(), backendPort: await freePort(), aiPort: await freePort(),
      python: process.env.DATASPHERE_TEST_PYTHON || path.join(root, 'ai-pipeline/venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
      systemDb: 'datasphere_test_system', businessDb: 'datasphere_test_business', resources: ['private PostgreSQL cluster', 'system database', 'synthetic business database', 'datasphere_ro role'] };
    write(path.join(dir, 'resources.json'), state);
    write(path.join(dir, 'baseline-source.json'), fingerprint());
    for (const [name, args] of [['status', ['status', '--short']], ['commit', ['rev-parse', 'HEAD']], ['branch', ['branch', '--show-current']]]) run(dir, `initial-git-${name}`, 'git', args);
    run(dir, 'node-version', process.execPath, ['--version']);
    run(dir, 'python-version', state.python, ['--version']);
    run(dir, 'python-dependencies', state.python, ['-m', 'pip', 'list', '--format=json']);
    for (const folder of ['.', 'backend', 'frontend']) run(dir, `npm-dependencies-${folder === '.' ? 'root' : folder}`, process.execPath,
      [npmCli, 'ls', '--depth=0', '--json'], process.env, path.resolve(root, folder));
    const exe = name => path.join(pgBin, name + (process.platform === 'win32' ? '.exe' : ''));
    if (!run(dir, 'initdb', exe('initdb'), ['-D', state.cluster, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'])) throw new Error('initdb failed; see log');
    if (!run(dir, 'pg-start', exe('pg_ctl'), ['-D', state.cluster, '-l', path.join(dir, 'postgres.log'), '-o', `-p ${state.pgPort} -h 127.0.0.1 -c unix_socket_directories=`, '-w', 'start'])) throw new Error('PostgreSQL startup failed');
    const c = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database: 'postgres' });
    await c.connect();
    try {
      for (const db of [state.systemDb, state.businessDb]) {
        await c.query(`CREATE DATABASE ${c.escapeIdentifier(db)}`);
        await c.query(`COMMENT ON DATABASE ${c.escapeIdentifier(db)} IS ${c.escapeLiteral(`datasphere-test:${id}`)}`);
      }
      write(path.join(dir, 'postgres-version.json'), (await c.query('SELECT version()')).rows);
    } finally { await c.end(); }
    await assertOwned(state, dir);
    if (!run(dir, 'seed-synthetic-business', process.execPath, ['backend/scripts/demo-db/seed.js'], environment(state, dir))) throw new Error('Synthetic seeder failed');
    console.log(`RUN_DIRECTORY=${dir}`);
    return;
  }
  if (!directory) throw new Error('Usage: node scripts/test-run.cjs setup | baseline|final|browser|wire|model|cleanup RUN_DIRECTORY');
  const dir = path.resolve(directory);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'resources.json')));
  await assertOwned(state, dir);
  const env = environment(state, dir);
  if (action === 'cleanup') {
    const ok = run(dir, 'pg-stop', path.join(state.pgBin, 'pg_ctl' + (process.platform === 'win32' ? '.exe' : '')), ['-D', state.cluster, '-m', 'fast', '-w', 'stop']);
    if (!ok) throw new Error('Cluster stop failed');
    // Retain the stopped cluster as evidence. No recursive filesystem deletion.
    state.cleaned_at = new Date().toISOString(); state.cleanup = 'Only this run cluster stopped; database files retained for review. No shared resources touched.';
    write(path.join(dir, 'resources.json'), state); return;
  }
  if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Invalid evidence label');
  const phase = path.join(dir, label);
  fs.mkdirSync(phase, { recursive: false });
  write(path.join(phase, 'source-fingerprint.json'), fingerprint());
  env.DATASPHERE_EVIDENCE_DIR = phase;
  if (action === 'browser') {
    // Server-side SQL evidence for the browser's zero-execution assertions.
    const c = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database: state.businessDb });
    await c.connect();
    try {
      await c.query("ALTER SYSTEM SET log_line_prefix = '%m [%p] %u@%d '");
      await c.query('SELECT pg_reload_conf()');
      await c.query(`ALTER ROLE datasphere_ro IN DATABASE ${c.escapeIdentifier(state.businessDb)} SET log_statement = 'all'`);
    } finally { await c.end(); }
    const ro = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'datasphere_ro', database: state.businessDb });
    await ro.connect();
    try {
      const setting = (await ro.query('SHOW log_statement')).rows[0].log_statement;
      if (setting !== 'all') throw new Error('Business SQL logging is required');
      write(path.join(phase, 'business-query-logging.json'), { role: 'datasphere_ro', database: state.businessDb, log_statement: setting, log: '../postgres.log' });
    } finally { await ro.end(); }
  }
  let ok;
  if (['baseline', 'final'].includes(action)) ok = run(phase, 'verification', process.execPath, ['scripts/verify.mjs', '--build'], env);
  else if (action === 'browser') ok = run(phase, 'playwright', process.execPath, ['node_modules/@playwright/test/cli.js', 'test'], env);
  else if (action === 'wire') ok = run(phase, 'wire-smoke', process.execPath, ['scripts/smoke-wire.cjs'], env);
  else if (action === 'model') ok = run(phase, 'real-model-http', process.execPath, ['scripts/real-model-smoke.cjs'], env);
  else throw new Error(`Unknown action: ${action}`);
  process.exitCode = ok ? 0 : 1;
}
module.exports = { environment, assertOwned, fingerprint };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
