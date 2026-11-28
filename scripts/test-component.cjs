// Focused runs inherit the same positively identified disposable environment.
// Application services/.env are never used as test database configuration.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { environment, assertOwned, fingerprint } = require('./test-run.cjs');
const root = path.resolve(__dirname, '..');
const [directory, component, ...options] = process.argv.slice(2);
const suites = new Set(['backend', 'ai-pipeline', 'ai-training', 'frontend', 'browser', 'build']);
async function main() {
  if (!directory || !suites.has(component)) throw new Error('Usage: node scripts/test-component.cjs RUN_DIRECTORY backend|ai-pipeline|ai-training|frontend|browser|build [test-runner arguments]');
  const dir = path.resolve(directory);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'resources.json'), 'utf8'));
  await assertOwned(state, dir);
  const phase = path.join(dir, `focused-${component}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`);
  fs.mkdirSync(phase);
  const write = (name, value) => fs.writeFileSync(path.join(phase, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  write('source-fingerprint.json', fingerprint());
  const env = { ...environment(state, dir), HYBRID_INTENT: 'off', DATASPHERE_EVIDENCE_DIR: phase };
  let command = process.execPath, args, cwd = root;
  if (component === 'backend') {
    cwd = path.join(root, 'backend');
    args = ['node_modules/jest/bin/jest.js', '--runInBand', ...options, '--json', `--outputFile=${path.join(phase, 'backend.json')}`];
  } else if (component === 'frontend') {
    cwd = path.join(root, 'frontend');
    args = ['node_modules/vitest/vitest.mjs', 'run', ...options, '--reporter=default', '--reporter=json', `--outputFile=${path.join(phase, 'frontend.json')}`];
  } else if (component.startsWith('ai-')) {
    command = state.python; cwd = path.join(root, component);
    args = ['-m', 'pytest', ...(options.length ? options : ['tests']), '-q', `--junitxml=${path.join(phase, component + '.xml')}`, '-o', `cache_dir=${path.join(phase, 'pytest-cache')}`];
  } else if (component === 'build') {
    cwd = path.join(root, 'frontend'); args = ['node_modules/vite/bin/vite.js', 'build', ...options];
  } else {
    // The existing zero-execution scenario requires server-side SQL evidence.
    const { createRequire } = require('node:module');
    const { Client } = createRequire(path.join(root, 'backend/package.json'))('pg');
    const c = new Client({ host: '127.0.0.1', port: state.pgPort, user: 'postgres', database: state.businessDb });
    await c.connect();
    try {
      await c.query("ALTER SYSTEM SET log_line_prefix = '%m [%p] %u@%d '");
      await c.query('SELECT pg_reload_conf()');
      await c.query(`ALTER ROLE datasphere_ro IN DATABASE ${c.escapeIdentifier(state.businessDb)} SET log_statement = 'all'`);
    } finally { await c.end(); }
    args = ['node_modules/@playwright/test/cli.js', 'test', ...options];
  }
  const started = new Date();
  const log = path.join(phase, 'output.log');
  const fd = fs.openSync(log, 'wx');
  const result = spawnSync(command, args, { cwd, env, windowsHide: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  let counts, reportError;
  try {
    if (['backend', 'frontend'].includes(component)) {
      const report = JSON.parse(fs.readFileSync(path.join(phase, component + '.json'), 'utf8'));
      counts = { collected: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, skipped: report.numPendingTests };
    } else if (component.startsWith('ai-')) {
      const xml = fs.readFileSync(path.join(phase, component + '.xml'), 'utf8');
      const collected = (xml.match(/<testcase\b/g) || []).length;
      const failed = (xml.match(/<(?:failure|error)\b/g) || []).length;
      const skipped = (xml.match(/<skipped\b/g) || []).length;
      counts = { collected, passed: collected - failed - skipped, failed, skipped };
    } else if (component === 'browser') {
      const report = JSON.parse(fs.readFileSync(path.join(phase, 'playwright.json'), 'utf8'));
      counts = { collected: report.stats.expected + report.stats.unexpected + report.stats.skipped + report.stats.flaky,
        passed: report.stats.expected, failed: report.stats.unexpected, skipped: report.stats.skipped, flaky: report.stats.flaky };
    }
  } catch (error) { reportError = error.message; }
  const noExecutedTests = component !== 'build' && (!counts || !(counts.passed + counts.failed > 0));
  const exitCode = result.status === 0 && !result.error && !reportError && !noExecutedTests ? 0
    : Number.isInteger(result.status) && result.status > 0 ? result.status : 1;
  write('command.json', { command, args, cwd, started_at: started.toISOString(), completed_at: new Date().toISOString(),
    duration_seconds: (Date.now() - started.getTime()) / 1000, exit_code: exitCode, child_exit_code: result.status, signal: result.signal,
    counts, report_error: reportError, no_executed_tests: noExecutedTests,
    error: result.error?.message, log, source_commit: fs.readFileSync(path.join(dir, 'initial-git-commit.log'), 'utf8').trim(),
    boundary: component === 'browser' ? 'Real React/Express/private PostgreSQL; controlled AI and mail transport' : 'See docs/QA_RUNBOOK.md suite boundaries' });
  console.log(fs.readFileSync(log, 'utf8'));
  if (noExecutedTests) console.error('No executed test cases: this selection is not a pass.');
  console.log(`EVIDENCE_DIRECTORY=${phase}`);
  process.exitCode = exitCode;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
