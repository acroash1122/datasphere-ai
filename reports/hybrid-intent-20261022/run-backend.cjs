// Evidence helper: tests only the ownership-verified cluster created for this task.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { environment, assertOwned } = require('../../scripts/test-run.cjs');
const root = path.resolve(__dirname, '../..');

(async () => {
  const directory = path.resolve(process.argv[2]);
  const label = process.argv[3] || 'backend-tests';
  if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Invalid evidence label');
  const state = JSON.parse(fs.readFileSync(path.join(directory, 'resources.json')));
  await assertOwned(state, directory);
  const args = ['node_modules/jest/bin/jest.js', '--runInBand', '--silent', '--json',
    '--outputFile=' + path.join(__dirname, label + '.json')];
  const started = new Date();
  const fd = fs.openSync(path.join(__dirname, label + '.log'), 'wx');
  const result = spawnSync(process.execPath, args, {
    cwd: path.join(root, 'backend'), env: environment(state, directory),
    windowsHide: true, stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  fs.writeFileSync(path.join(__dirname, label + '-command.json'), JSON.stringify({
    command: process.execPath, args, cwd: path.join(root, 'backend'),
    started_at: started.toISOString(), completed_at: new Date().toISOString(),
    exit_code: result.status, isolated_cluster: directory,
  }, null, 2));
  console.log('Backend test exit:', result.status);
  process.exitCode = result.status ?? 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
