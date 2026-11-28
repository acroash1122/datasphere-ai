// Read-only evidence synthesis. Never executes tests, invents passes or loads .env.
// Usage: node scripts/qa-evidence.cjs RUN_DIRECTORY [gate-phase] [browser-phase]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const [directory, gatePhase = 'baseline', browserPhase = 'browser-reviewed'] = process.argv.slice(2);
if (!directory) throw new Error('A completed run directory is required');
const dir = path.resolve(directory);
const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const gate = read(`${gatePhase}/verification.json`), browser = read(`${browserPhase}/playwright.json`);
const resources = read('resources.json');
const cases = [], browserCases = [];
for (const boundary of ['backend', 'frontend']) {
  for (const file of read(`${gatePhase}/${boundary}.json`).testResults) {
    for (const test of file.assertionResults) cases.push({ boundary, file: path.relative(root, file.name).replaceAll('\\', '/'),
      name: test.fullName, title: test.title, status: test.status, failures: test.failureMessages, report: `${gatePhase}/${boundary}.json` });
  }
}
const decode = value => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const boundary of ['ai-pipeline', 'ai-training']) {
  const report = `${gatePhase}/${boundary}.xml`, xml = fs.readFileSync(path.join(dir, report), 'utf8');
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attributes = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], decode(a[2])]));
    const module = attributes.classname.split('.').find(p => p.startsWith('test_'));
    cases.push({ boundary, file: module ? `${boundary}/tests/${module}.py` : null,
      name: `${attributes.classname}::${attributes.name}`, title: attributes.name,
      status: /<(failure|error)\b/.test(m[2] || '') ? 'failed' : /<skipped\b/.test(m[2] || '') ? 'skipped' : 'passed', report });
  }
}
function walk(suites) {
  for (const suite of suites || []) {
    for (const spec of suite.specs || []) for (const test of spec.tests || []) {
      const result = test.results.at(-1);
      browserCases.push({ boundary: 'Browser integration; controlled AI', file: spec.file, name: spec.title,
        status: result?.status, retry: result?.retry, duration_ms: result?.duration,
        failures: result?.errors?.map(e => e.message.replace(/\u001b\[[0-9;]*m/g, '')),
        attachments: result?.attachments, report: `${browserPhase}/playwright.json` });
    }
    walk(suite.suites);
  }
}
walk(browser.suites);
const total = gate.results.filter(r => r.counts).reduce((sum, r) => {
  for (const k of ['total', 'passed', 'failed', 'skipped']) sum[k] += r.counts[k]; return sum;
}, { total: 0, passed: 0, failed: 0, skipped: 0 });
if (total.total !== cases.length) throw new Error('Machine report totals disagree with case catalogue');
const groups = Object.values(cases.reduce((out, c) => {
  const key = `${c.boundary}:${c.file}`;
  const row = out[key] ||= { boundary: c.boundary, file: c.file, collected: 0, passed: 0, failed: 0, skipped: 0 };
  row.collected++; row[c.status === 'pending' ? 'skipped' : c.status]++; return out;
}, {}));
const skip = new Set(['.git', 'node_modules', 'venv', '.venv', 'artifacts', '.pgtest', '.pytest_cache', '__pycache__', 'output', '.cache']);
const repos = [], instructions = [], discoveryErrors = [];
function discover(folder) {
  try {
    if (fs.existsSync(path.join(folder, '.git'))) repos.push(folder);
    if (fs.existsSync(path.join(folder, 'AGENTS.md'))) instructions.push(path.join(folder, 'AGENTS.md'));
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !skip.has(entry.name)) discover(path.join(folder, entry.name));
    }
  } catch (error) { discoveryErrors.push({ folder, code: error.code }); }
}
discover(path.dirname(root));
const commands = [];
for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  if (!entry.isDirectory() || ['postgres', 'coverage'].includes(entry.name)) continue;
  const phase = path.join(dir, entry.name);
  for (const file of fs.readdirSync(phase).filter(f => f.endsWith('.command.json') || f === 'command.json')) {
    const record = JSON.parse(fs.readFileSync(path.join(phase, file), 'utf8'));
    commands.push({ phase: entry.name, ...record });
  }
}
const before = read(`${gatePhase}/source-fingerprint.json`);
const appPrefixes = ['backend/src/', 'frontend/src/', 'ai-pipeline/', 'ai-training/scripts/'];
const appFiles = before.files.filter(e => appPrefixes.some(p => e.file.startsWith(p)) && !e.file.includes('/tests/') && !e.file.includes('/__tests__/'));
const changed = appFiles.filter(e => !fs.existsSync(path.join(root, e.file)) || sha(path.join(root, e.file)) !== e.sha256).map(e => e.file);
const historicalDir = path.join(root, 'artifacts/automated/20261018T183044334Z-ecd3ec');
const historical = {};
for (const file of ['final/verification.json', 'browser-final/playwright.json', 'wire-final/wire-smoke.json', 'model/real-model.json', 'summary.json']) {
  const p = path.join(historicalDir, file);
  historical[file] = fs.existsSync(p) ? { exists: true, sha256: sha(p) } : { exists: false, status: 'historical claim not independently verified' };
}
const requirementFile = path.join(historicalDir, 'requirements-source.json');
const requirements = fs.existsSync(requirementFile) ? JSON.parse(fs.readFileSync(requirementFile, 'utf8')) : null;
const pdf = path.join(path.dirname(root), 'SDD_DataSphere AI (1).pdf');
const requirementEvidence = { original_pdf_exists: fs.existsSync(pdf), original_pdf_sha256: fs.existsSync(pdf) ? sha(pdf) : null,
  matches_archived_pdf: Boolean(requirements && fs.existsSync(pdf) && sha(pdf) === requirements.pdf_sha256),
  archived_excerpts: path.relative(root, requirementFile), full_extraction_available: Boolean(requirements && fs.existsSync(requirements.source)),
  limitation: 'Only archived Chapter 2 excerpts tied to the matching original PDF hash are reused. Updated requirement versions and unmapped features remain unverified.' };
const versions = {};
for (const folder of ['root', 'backend', 'frontend']) {
  const dep = read(`npm-dependencies-${folder}.log`);
  versions[folder] = Object.fromEntries(Object.entries(dep.dependencies || {}).map(([name, info]) => [name, info.version]));
}
versions.python = read('python-dependencies.log');
const report = { generated_at: new Date().toISOString(), run_id: resources.id,
  git: { root, branch: fs.readFileSync(path.join(dir, 'initial-git-branch.log'), 'utf8').trim(),
    commit: fs.readFileSync(path.join(dir, 'initial-git-commit.log'), 'utf8').trim(), dirty: true, initial_status: 'initial-git-status.log' },
  discovery: { workspace: path.dirname(root), repositories: repos, instruction_files: instructions, errors: discoveryErrors,
    excluded_runtime_directories: [...skip], submodules: fs.existsSync(path.join(root, '.gitmodules')) ? 'Inspect .gitmodules' : 'No .gitmodules; git submodule status empty' },
  selected_gate: gatePhase, selected_browser: browserPhase, unit_api_component: total,
  gate_suites: gate.results, per_file: groups, browser: { ...browser.stats, command: `${browserPhase}/playwright.command.json`, scenarios: browserCases.length },
  wire: read('wire-final/wire-smoke.json'), model: read('model/real-model.json'),
  hosted_ci: { status: 'NOT RUN / hosted execution unverified', reason: 'Workflow inspected; no hosted execution record available locally; gh is not installed; no push or CI trigger performed' },
  tested_source: { gate: { phase: gatePhase, sha256: before.sha256 }, browser: { phase: browserPhase, sha256: read(`${browserPhase}/source-fingerprint.json`).sha256 },
    application_files_compared: appFiles.length, application_files_changed_since_gate: changed },
  versions, commands, historical_artifact_integrity: historical, requirements: requirementEvidence, resources,
  counting: 'Only selected gate contributes unit/API/component totals. Browser scenarios and seven HTTP check groups remain separate; reruns/focused checks are not added.' };
write('qa-test-cases.json', [...cases, ...browserCases]);
write('qa-evidence.json', report);
console.log(JSON.stringify({ unit_api_component: total, browser: report.browser, wire_passed: report.wire.passed,
  model: report.model.status, application_files_changed_since_gate: changed, repositories: repos, instruction_files: instructions, discovery_errors: discoveryErrors }, null, 2));
