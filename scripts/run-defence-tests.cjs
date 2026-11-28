// One command: create an owned test environment, run scenarios, retain evidence,
// and stop only the disposable PostgreSQL cluster created by this invocation.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const usage = 'Usage: node scripts/run-defence-tests.cjs [all|core|ui] [--headless]';
if (args.includes('--help')) {
  console.log(usage);
  process.exit(0);
}
const selection = args.find(arg => !arg.startsWith('--')) || 'all';
if (!['all', 'core', 'ui'].includes(selection) ||
    args.filter(arg => !arg.startsWith('--')).length > 1 ||
    args.some(arg => arg.startsWith('--') && arg !== '--headless')) {
  console.error(usage);
  process.exit(2);
}
const env = { ...process.env, HYBRID_INTENT: 'off' };
function run(script, scriptArgs, capture = false) {
  return new Promise(resolve => {
    let stdout = '';
    const child = spawn(process.execPath, [script, ...scriptArgs], {
      cwd: root, env, windowsHide: true,
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
    if (capture) child.stdout.on('data', chunk => {
      stdout += chunk.toString();
      process.stdout.write(chunk);
    });
    child.once('error', error => resolve({ exit_code: 1, error: error.message, stdout }));
    child.once('close', (code, signal) => resolve({ exit_code: code ?? 1, signal, stdout }));
  });
}
async function main() {
  const startedAt = new Date().toISOString();
  console.log('Preparing a fresh disposable DataSphere test environment...');
  const setup = await run('scripts/test-run.cjs', ['setup'], true);
  const match = setup.stdout.match(/^RUN_DIRECTORY=(.+)\r?$/m);
  if (setup.exit_code !== 0 || !match) {
    console.error('Test setup failed. Review the setup output and its artifact logs.');
    if (setup.error) console.error(setup.error);
    process.exitCode = 1;
    return;
  }
  const directory = path.resolve(match[1].trim());
  if (path.dirname(directory) !== path.join(root, 'artifacts', 'automated')) {
    throw new Error('Setup returned a directory outside artifacts/automated.');
  }
  let tests, cleanup;
  try {
    const flags = selection !== 'core' && !args.includes('--headless') ? ['--headed'] : [];
    tests = await run('scripts/defence-tests.cjs', [directory, selection, ...flags]);
  } finally {
    console.log('Stopping this run\'s disposable database; reports are retained...');
    cleanup = await run('scripts/test-run.cjs', ['cleanup', directory]);
    const summary = {
      selection, browser_mode: selection === 'core' ? null : args.includes('--headless') ? 'headless' : 'headed',
      started_at: startedAt, completed_at: new Date().toISOString(),
      run_directory: directory, tests_exit_code: tests?.exit_code ?? 1,
      tests_error: tests?.error, cleanup_exit_code: cleanup.exit_code, cleanup_error: cleanup.error,
      boundary: 'Existing defence scenarios; controlled AI responses, disposable databases, captured test email.',
    };
    fs.writeFileSync(path.join(directory, 'automatic-defence-summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
    console.log(`REPORT_DIRECTORY=${directory}`);
    console.log(`Tests: ${summary.tests_exit_code === 0 ? 'PASS' : 'FAIL'}; cleanup: ${cleanup.exit_code === 0 ? 'complete' : 'FAILED (see logs)'}`);
  }
  process.exitCode = tests?.exit_code === 0 && cleanup.exit_code === 0 ? 0 : 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
