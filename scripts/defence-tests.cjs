// Seven new scenarios, using the existing ownership-checked test runner.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const [directory, selection = 'all', ...flags] = process.argv.slice(2);
const valid = /^(all|core|ui|CORE-0[12]|UI-0[1-5])$/;
if (!directory || !valid.test(selection) || flags.some(flag => !['--headed', '--debug'].includes(flag))) {
  console.error('Usage: node scripts/defence-tests.cjs RUN_DIRECTORY all|core|ui|CORE-01|CORE-02|UI-01..UI-05 [--headed|--debug]');
  process.exit(2);
}
const tasks = [];
if (['all', 'core', 'CORE-01'].includes(selection)) tasks.push({ id: 'CORE-01', component: 'ai-pipeline', args: ['tests/test_core_query_defence.py'] });
if (['all', 'core', 'CORE-02'].includes(selection)) tasks.push({ id: 'CORE-02', component: 'backend', args: ['--runTestsByPath', 'tests/core-workflow.defence.test.js'] });
if (['all', 'ui'].includes(selection) || selection.startsWith('UI-')) tasks.push({
  id: selection.startsWith('UI-') ? selection : 'UI-01..UI-05', component: 'browser',
  args: ['browser-tests/ui-defence.spec.cjs', ...(selection.startsWith('UI-') ? ['--grep', selection + ':'] : []), ...flags],
});
const results = [];
for (const task of tasks) {
  console.log(`\nRunning ${task.id}: ${task.component}`);
  const result = spawnSync(process.execPath, ['scripts/test-component.cjs', path.resolve(directory), task.component, ...task.args],
    { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, HYBRID_INTENT: 'off' } });
  results.push({ scenario: task.id, exit_code: result.status, error: result.error?.message });
}
console.table(results);
process.exitCode = results.every(result => result.exit_code === 0 && !result.error) ? 0 : 1;
