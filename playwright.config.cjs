const { defineConfig } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const resourceFile = process.env.DATASPHERE_TEST_RESOURCE_FILE;
if (!resourceFile) throw new Error('Run browser tests through scripts/test-run.cjs (docs/TESTING.md).');
const state = JSON.parse(fs.readFileSync(resourceFile));
const { environment } = require('./scripts/test-run.cjs');
const env = environment(state, path.dirname(resourceFile));
const evidence = process.env.DATASPHERE_EVIDENCE_DIR;
if (!evidence) throw new Error('An unused evidence directory is required.');
const baseURL = `http://127.0.0.1:${state.frontendPort}`;
module.exports = defineConfig({
  testDir: './browser-tests', timeout: 30000, expect: { timeout: 10000 },
  fullyParallel: false, workers: 1, retries: 0,
  outputDir: path.join(evidence, 'test-results'),
  reporter: [['list'], ['json', { outputFile: path.join(evidence, 'playwright.json') }],
    ['html', { outputFolder: path.join(evidence, 'html'), open: 'never' }]],
  use: { baseURL, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off' },
  webServer: [
    { command: 'node scripts/browser-controlled-ai.mjs', url: `http://127.0.0.1:${state.aiPort}/health`,
      reuseExistingServer: false, env: { ...env, CONTROLLED_AI_PORT: String(state.aiPort) } },
    { command: 'node scripts/browser-backend.cjs', url: `http://127.0.0.1:${state.backendPort}/health`,
      reuseExistingServer: false, timeout: 60000, env: { ...env, PORT: String(state.backendPort),
        AI_SERVICE_URL: `http://127.0.0.1:${state.aiPort}`, DATASPHERE_TEST_MAILBOX: path.join(evidence, 'mailbox.json') } },
    { command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${state.frontendPort} --strictPort`,
      cwd: path.join(__dirname, 'frontend'), url: baseURL, reuseExistingServer: false,
      env: { ...env, DATASPHERE_API_PROXY: `http://127.0.0.1:${state.backendPort}` } },
  ],
});
