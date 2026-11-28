# Automated testing

For the 22 October 2026 audit, current failures and coverage boundaries, read [QA_AUDIT.md](QA_AUDIT.md), [QA_COVERAGE.md](QA_COVERAGE.md) and the copy-paste PowerShell [QA_RUNBOOK.md](QA_RUNBOOK.md). The older `TEST_REPORT.md` describes its own historical execution.

Use the existing Jest/Supertest, pytest, Vitest/Testing Library and Playwright suites. Application tests use deterministic model doubles. Browser integration with controlled AI uses real React, Express, authentication, authorization, migrations, persistence and PostgreSQL execution; the internal AI HTTP service and Nodemailer transport are controlled doubles. It does not measure model quality.

## Prerequisites

- Node 24+, dependencies from the root, backend and frontend lockfiles.
- PostgreSQL server binaries (`initdb`, `pg_ctl`) available locally; no application database is needed.
- Python 3.13 with `ai-pipeline/requirements-test.txt` and CPU torch installed. Existing local interpreter paths can be reused.
- Playwright Chromium. The optional model smoke additionally needs already-cached Qwen weights, checkpoint-875, transformers/peft and at least 8 GiB available RAM. It never downloads weights or retrains.

From the repository root:

```powershell
npm ci
npm ci --prefix backend
npm ci --prefix frontend
npx playwright install chromium
# If creating a new Python test environment:
python -m venv ai-pipeline/venv
ai-pipeline/venv/Scripts/python.exe -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
ai-pipeline/venv/Scripts/python.exe -m pip install -r ai-pipeline/requirements-test.txt
```

On Linux use `venv/bin/python`, and install Chromium OS dependencies with `npx playwright install --with-deps chromium`. PostgreSQL initialization must run as a non-root user.

## Isolation and execution

The runner never loads `backend/.env`. It creates a new cluster inside a unique `artifacts/automated/<UTC timestamp>-<random suffix>/postgres` directory. All ports are allocated separately from normal application ports. Both databases are newly created: `datasphere_test_system` and `datasphere_test_business`. Their ownership comments contain the run ID. The runner verifies the actual PostgreSQL data directory and ownership marker before connecting a verification phase or stopping the cluster.

The synthetic business seed recreates four tables, configures the `datasphere_ro` role and checks denied writes. Its cluster-wide role changes are confined to this new cluster. Jest global setup drops only the verified system database's public schema. Per-scenario resets truncate only fixture data there; migrations and roles remain. The legacy migration suite creates a random database without dropping any existing name and records its create/drop events. Browser scenarios reset system fixtures before every scenario and use synthetic Admin, Analyst and Viewer accounts.

External inference is disabled (`LLM_FALLBACK=off`, empty provider key, offline HF/Transformers settings). Test SMTP points at loopback port 9. Jest mocks SMTP; the browser process replaces Nodemailer's transport with local capture of a rendered invitation token. The normal application has no test-only HTTP endpoint. All fixture credentials are synthetic.

```powershell
# Optional overrides; paths must refer to installed binaries.
$env:DATASPHERE_PG_BIN = 'C:/Program Files/PostgreSQL/18/bin'
$env:DATASPHERE_TEST_PYTHON = (Resolve-Path 'ai-pipeline/venv/Scripts/python.exe').Path
node scripts/test-run.cjs setup

# Copy the exact RUN_DIRECTORY printed by setup:
$testRun = 'C:/path/to/datasphere-ai/artifacts/automated/<run-id>'
node scripts/test-run.cjs baseline $testRun
# Implement relevant fixes, then run the complete gate again:
node scripts/test-run.cjs final $testRun
node scripts/test-run.cjs browser $testRun
node scripts/test-run.cjs wire $testRun
node scripts/test-run.cjs model $testRun
node scripts/test-run.cjs cleanup $testRun
```

On Bash use `export DATASPHERE_PG_BIN=/usr/lib/postgresql/<installed-version>/bin`, `export DATASPHERE_TEST_PYTHON=/absolute/path/to/venv/bin/python`, and `testRun=...`. The remaining Node commands are identical, using `"$testRun"`.

Each phase refuses to overwrite an existing evidence directory. To repeat a check, supply a new evidence label:

```powershell
node scripts/test-run.cjs browser $testRun browser-after-fix
node scripts/test-run.cjs wire $testRun wire-after-fix
```

The baseline/final commands invoke `node scripts/verify.mjs --build`. Its underlying commands are backend `npm test -- --silent`, pipeline `python -m pytest tests -q`, training `python -m pytest tests -q -ra`, frontend `npm test -- --reporter=dot`, and frontend `npm run build`, in the corresponding directories. Evidence mode additionally requests Jest JSON/coverage, pytest JUnit XML and Vitest JSON. The runner records the exact expanded commands, working directories, UTC start/end times and exit codes. It checks nonzero discovered counts. No arbitrary coverage target is imposed.

Direct backend `npm test` now requires an explicitly marked disposable database and `DATASPHERE_TEST_RUN_ID`; a database name containing “test” alone cannot authorize destructive setup. Use the runner to establish these settings. Do not point the demo seeder or reset hooks at a shared application database.

## Browser and HTTP checks

Playwright uses one worker, no retries, accessible locators and response/DOM conditions. It launches fresh services and refuses to reuse existing servers. Successful schema/result/Viewer screenshots are attached; failures retain screenshots and traces. JSON and HTML reports live in the phase directory. Role-specific sessions are issued by the real backend.

The safety scenario checks both absent `EXECUTED` audit events and zero business-role statements in PostgreSQL's server log. The harness enables statement logging only for the synthetic business role in the private cluster. History restoration checks unchanged inference-call and execution-event counts.

The wire smoke uses the actual FastAPI graph for pre-inference blocking/clarification with the model unloaded. It is separate from browser integration and actual-model verification. The optional model command records PASSED, FAILED or NOT RUN in `model/real-model.json`; an exit code of zero with NOT RUN is **not** a model pass. If prerequisites permit execution, it compares the returned customer count against a separate PostgreSQL query and checks trace linkage rather than exact SQL text.

## Evidence and cleanup

Keep the timestamped run directory: raw logs, command metadata, runtime/dependency inventories, initial Git state, SHA-256 source fingerprints, JSON/XML reports, coverage, browser attachments, resource events and model status. See [TEST_REPORT.md](TEST_REPORT.md) for the recorded run and requirement scope. Gold-as-prediction and mock-generator evaluation tests verify scoring utilities, not actual model accuracy.

`cleanup` verifies ownership and stops only the private cluster via its exact data directory. It retains stopped database files and evidence for review. Playwright tears down its own service processes; the HTTP smoke stops its own FastAPI process tree. Never kill unrelated servers or reset the normal `.pgtest` cluster. If a phase fails, run cleanup using that run's manifest; do not reuse a failed phase label.

CI keeps the deterministic backend, AI and frontend jobs and adds an isolated browser job with artifact upload and cleanup. The backend service database receives a run-specific ownership marker. The browser job initializes its own cluster using installed PostgreSQL binaries. Heavy real-model checks remain optional. A local pass or workflow file does not establish a hosted CI pass.
