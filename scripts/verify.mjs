import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, openSync, closeSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// No root dependencies. Run the existing suites against the test databases;
// never load backend/.env here or connect to the application system database.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const options = new Set(process.argv.slice(2));
if ([...options].some(option => option !== '--build')) {
  console.error('Usage: node scripts/verify.mjs [--build]');
  process.exit(2);
}

const npmCli = process.env.npm_execpath || [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
  join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find(existsSync);
const configuredPython = process.env.DATASPHERE_TEST_PYTHON;
const python = configuredPython
  ? (isAbsolute(configuredPython) ? configuredPython : resolve(root, configuredPython))
  : [join(root, 'ai-pipeline', 'venv', 'Scripts', 'python.exe'),
     join(root, 'ai-pipeline', 'venv', 'bin', 'python'),
     join(root, 'ai-pipeline', '.venv', 'Scripts', 'python.exe'),
     join(root, 'ai-pipeline', '.venv', 'bin', 'python')].find(existsSync);

if (!npmCli || !existsSync(npmCli) || !python || !existsSync(python)) {
  console.error('Install backend/frontend dependencies and the AI test environment first (see README).');
  console.error('For a different Python environment set DATASPHERE_TEST_PYTHON to its interpreter path.');
  process.exit(2);
}

const suites = [
  { name: 'backend', cwd: 'backend', command: process.execPath, args: [npmCli, 'test', '--', '--silent'] },
  { name: 'ai-pipeline', cwd: 'ai-pipeline', command: python, args: ['-m', 'pytest', 'tests', '-q'] },
  { name: 'ai-training', cwd: 'ai-training', command: python, args: ['-m', 'pytest', 'tests', '-q', '-ra'] },
  { name: 'frontend', cwd: 'frontend', command: process.execPath, args: [npmCli, 'test', '--', '--reporter=dot'] },
];
if (options.has('--build')) {
  suites.push({ name: 'frontend-build', cwd: 'frontend', command: process.execPath, args: [npmCli, 'run', 'build'] });
}

const started = new Date();
const results = [];
const evidence = process.env.DATASPHERE_EVIDENCE_DIR;
for (const suite of suites) {
  console.log(`\nDataSphere verification: ${suite.name}`);
  const t = performance.now();
  const args = [...suite.args];
  if (evidence) {
    if (suite.name === 'backend') args.push('--json', `--outputFile=${join(evidence, 'backend.json')}`, '--coverage', '--coverageReporters=json-summary', '--coverageReporters=json', `--coverageDirectory=${join(evidence, 'coverage')}`);
    if (suite.name.startsWith('ai-')) args.push(`--junitxml=${join(evidence, suite.name + '.xml')}`, '-o', `cache_dir=${join(evidence, suite.name + '-cache')}`);
    if (suite.name === 'frontend') args.push('--reporter=json', `--outputFile=${join(evidence, 'frontend.json')}`);
  }
  const log = evidence ? join(evidence, suite.name + '.log') : null;
  const fd = log ? openSync(log, 'wx') : null;
  const suiteStarted = new Date().toISOString();
  const result = spawnSync(suite.command, args, {
    cwd: join(root, suite.cwd), stdio: fd === null ? 'inherit' : ['ignore', fd, fd], windowsHide: true,
    env: { ...process.env, LLM_FALLBACK: 'off', MODEL_PRELOAD: 'false' },
  });
  if (fd !== null) { closeSync(fd); console.log(readFileSync(log, 'utf8')); }
  let counts;
  if (evidence && suite.name !== 'frontend-build') {
    try {
      if (['backend', 'frontend'].includes(suite.name)) {
        const report = JSON.parse(readFileSync(join(evidence, suite.name + '.json'), 'utf8'));
        counts = { total: report.numTotalTests, passed: report.numPassedTests, failed: report.numFailedTests, skipped: report.numPendingTests };
      } else {
        const xml = readFileSync(join(evidence, suite.name + '.xml'), 'utf8');
        const total = (xml.match(/<testcase\b/g) || []).length;
        const failed = (xml.match(/<(?:failure|error)\b/g) || []).length;
        const skipped = (xml.match(/<skipped\b/g) || []).length;
        counts = { total, passed: total - failed - skipped, failed, skipped };
      }
    } catch { counts = { total: 0, error: 'Test report missing or unreadable' }; }
  }
  if (result.error) console.error(`Could not run ${suite.name}: ${result.error.message}`);
  results.push({ suite: suite.name, passed: result.status === 0 && !result.error && (!counts || counts.total > 0), counts,
    exit_code: result.status, signal: result.signal, seconds: Math.round((performance.now() - t) / 100) / 10,
    command: suite.command, args, cwd: join(root, suite.cwd), started_at: suiteStarted,
    completed_at: new Date().toISOString(), log });
  // Continue after a failed suite so one command reports all failures.
}

const passed = results.every(result => result.passed);
mkdirSync(join(root, 'artifacts'), { recursive: true });
writeFileSync(evidence ? join(evidence, 'verification.json') : join(root, 'artifacts', 'verification.json'), JSON.stringify({
  started_at: started.toISOString(), completed_at: new Date().toISOString(),
  passed, results,
}, null, 2) + '\n');
console.table(results);
console.log(`Verification ${passed ? 'passed' : 'failed'}. Report: artifacts/verification.json`);
process.exitCode = passed ? 0 : 1;
