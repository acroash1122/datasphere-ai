// Read existing reports only; never runs tests or reuses historical totals.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = path.resolve(process.argv[2] || '');
const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const gate = read('final/verification.json');
const browser = read('browser-final/playwright.json');
const wire = read('wire-final/wire-smoke.json');
const model = read('model/real-model.json');
const resources = read('resources.json');
const cases = [];
for (const suite of ['backend', 'frontend']) {
  const evidence = `final/${suite}.json`;
  for (const file of read(evidence).testResults) for (const test of file.assertionResults) {
    cases.push({ boundary: suite, expected_assertion: test.fullName, observed_outcome: test.status, source_file: file.name,
      evidence_artifact: evidence, failure_messages: test.failureMessages });
  }
}
const decode = text => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
for (const suite of ['ai-pipeline', 'ai-training']) {
  const evidence = `final/${suite}.xml`;
  const xml = fs.readFileSync(path.join(dir, evidence), 'utf8');
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], decode(a[2])]));
    cases.push({ boundary: suite, expected_assertion: `${attr.classname}::${attr.name}`,
      observed_outcome: /<(failure|error)\b/.test(m[2] || '') ? 'failed' : /<skipped\b/.test(m[2] || '') ? 'skipped' : 'passed', evidence_artifact: evidence });
  }
}
function browserCases(suites) {
  for (const suite of suites || []) {
    for (const spec of suite.specs || []) for (const test of spec.tests || []) {
      cases.push({ boundary: 'browser integration with controlled AI', expected_assertion: spec.title,
        observed_outcome: test.results.at(-1)?.status, evidence_artifact: 'browser-final/playwright.json',
        attachments: test.results.flatMap(result => result.attachments || []) });
    }
    browserCases(suite.suites);
  }
}
browserCases(browser.suites);
for (const check of wire.results) cases.push({ boundary: 'HTTP smoke without model', expected_assertion: check.check,
  observed_outcome: check.passed ? 'passed' : 'failed', evidence_artifact: 'wire-final/wire-smoke.json' });
write('test-cases.json', cases);
const count = gate.results.filter(r => r.counts).reduce((s, r) => {
  for (const key of ['total', 'passed', 'failed', 'skipped']) s[key] += r.counts[key]; return s;
}, { total: 0, passed: 0, failed: 0, skipped: 0 });
if (cases.filter(c => ['backend', 'frontend', 'ai-pipeline', 'ai-training'].includes(c.boundary)).length !== count.total) throw new Error('Per-case catalogue count differs from suite totals');
const summary = { run_id: resources.id, generated_at: new Date().toISOString(),
  git_commit: fs.readFileSync(path.join(dir, 'initial-git-commit.log'), 'utf8').trim(),
  branch: fs.readFileSync(path.join(dir, 'initial-git-branch.log'), 'utf8').trim(),
  tested_source: { evidence: 'final/source-fingerprint.json', sha256: read('final/source-fingerprint.json').sha256 },
  unit_api_component_tests: count,
  suites: gate.results, browser_integration_controlled_ai: { expected: browser.stats.expected, failed: browser.stats.unexpected,
    skipped: browser.stats.skipped, flaky: browser.stats.flaky, evidence: 'browser-final/playwright.json' },
  http_smoke_without_model: { passed: wire.passed, assertions_passed: wire.results.filter(r => r.passed).length, checks: 1, evidence: 'wire-final/wire-smoke.json' },
  actual_model_http_smoke: model, hosted_ci: 'NOT RUN', cleanup: resources.cleanup,
  initial_failures: [
    { classification: 'Test defect', observed: 'Training stalled after 33 completed tests; diagnostic stack blocked at schema extraction on hard-coded default DSN. Process terminated.', evidence: 'baseline/training-diagnostic.log', fix: 'Honor EVAL_PG_DSN in test availability/schema extraction; bound schema connection timeout.' },
    { classification: 'Environment/setup problem', observed: 'Frontend baseline: 153 passed, 1 lazy-route timeout under concurrent cold imports.', evidence: 'baseline/frontend.json', fix: 'Limit Vitest to two workers; keep assertions/timeouts unchanged.' },
    { classification: 'Test defects', observed: 'Initial browser run: 1 passed, 5 failed (four exact Ask locator timeouts; one expected 410 vs implemented 400 for invitation reuse).', evidence: 'browser-initial/playwright.json', fix: 'Match accessible Ask-arrow button; assert documented implemented 400 error.' },
  ],
  evidence_limitations: ['The existing wire script refreshed the previous artifacts/wire-smoke.json summary before redirection was implemented. Its prior content is not recoverable from this run. Timestamped run directories were not overwritten.',
    'Real-model generation NOT RUN for insufficient available RAM; no model-quality metrics measured. Hosted CI not executed.',
    'Coverage measures files loaded by Jest, not a universal application coverage percentage.'],
};
write('summary.json', summary);
const sourceFile = path.resolve(__dirname, '../../documentation-review/sdd.txt');
const pdf = path.resolve(__dirname, '../../SDD_DataSphere AI (1).pdf');
if (fs.existsSync(sourceFile)) {
  const text = fs.readFileSync(sourceFile, 'utf8');
  const ids = ['FR1.1', 'FR1.4', 'FR1.5', 'FR1.6', 'FR2.3', 'FR2.4', 'FR2.5', 'FR6.3', 'FR6.5', 'FR10.2'];
  write('requirements-source.json', { source: sourceFile, source_sha256: crypto.createHash('sha256').update(text).digest('hex'),
    pdf, pdf_sha256: fs.existsSync(pdf) ? crypto.createHash('sha256').update(fs.readFileSync(pdf)).digest('hex') : null,
    mapping_authority: 'Original SDD Chapter 2; its Chapter 5 uses conflicting IDs and is not authoritative for requirement meanings.',
    excerpts: ids.map(id => { const index = text.indexOf(id + ':'); return { id, verified_in_source: index >= 0,
      excerpt: index >= 0 ? text.slice(Math.max(0, index - 120), index + 630) : null }; }) });
}
console.log(JSON.stringify({ unit_api_component_tests: count, browser: summary.browser_integration_controlled_ai,
  wire: summary.http_smoke_without_model, model: model.status, cleanup: resources.cleanup }, null, 2));
