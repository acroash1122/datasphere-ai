# Running DataSphere AI tests in PowerShell

Use **Windows PowerShell**, with one terminal at the repository root:

```powershell
Set-Location 'C:\University\FYP\Project(DataSphere)\datasphere-ai'
```

The backend, frontend, AI pipeline and training utilities are folders in **one application Git repository**. A separate nested third-party BIRD benchmark checkout also exists under `ai-training/data/raw/bird-mini-dev/mini_dev`; it is not a Git submodule or another DataSphere service. Its benchmark helpers are not included in the application-suite counts. A test checks a specific expected outcome; green tests are evidence for those examples, not proof that every possible question is correct. See [QA_AUDIT.md](QA_AUDIT.md) and [QA_COVERAGE.md](QA_COVERAGE.md) for the audit and actual named cases.

For the **two additional core checks and five visible UI scenarios**, use [DEFENCE_TESTS.md](DEFENCE_TESTS.md). Its `scripts/defence-tests.cjs` wrapper supports individual scenario IDs and all seven together.

## 1. One-time installation

Skip this section when dependencies and Chromium are already installed. Installation needs network access. Stop any test run before changing its dependencies. These commands do not start application services.

```powershell
node --version
npm.cmd --version
Test-Path 'C:\Program Files\PostgreSQL\18\bin\initdb.exe'
```

Expected here: Node 24 or newer, a working npm, and `True` for PostgreSQL binaries. This audit used Node 24.11.1, npm 11.6.2, PostgreSQL 18.3 and Python 3.13.14. PostgreSQL's ordinary Windows service need not be running: the runner creates its own cluster.

```powershell
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Root dependency installation failed' }
npm.cmd ci --prefix backend
if ($LASTEXITCODE -ne 0) { throw 'Backend dependency installation failed' }
npm.cmd ci --prefix frontend
if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed' }
```

These install the versions in each lockfile. They replace that folder's installed dependencies, not project source or database records. Each must exit 0. There is no test report yet.

If the existing `ai-pipeline\venv\Scripts\python.exe` works, keep using it. Otherwise, with Python 3.13 installed:

```powershell
py -3.13 -m venv ai-pipeline\venv
.\ai-pipeline\venv\Scripts\python.exe -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw 'CPU torch installation failed' }
.\ai-pipeline\venv\Scripts\python.exe -m pip install -r ai-pipeline\requirements-test.txt
if ($LASTEXITCODE -ne 0) { throw 'Python test dependencies failed' }
npx.cmd playwright install chromium
if ($LASTEXITCODE -ne 0) { throw 'Chromium installation failed' }
```

Use `npm.cmd` and `npx.cmd` as shown: this PowerShell environment blocks the `npm.ps1` shim under its execution policy. The `.cmd` wrappers work without changing that policy. The test environment needs CPU torch for imports; it does **not** need to download Qwen or run training. Ordinary suites actively prevent loading real model weights. Actual-model testing has additional requirements and a separate status.

## 2. Every testing session: create an isolated environment

Use the root terminal above. You do **not** need your usual `uvicorn`, `npm run dev`, SMTP or normal application database for these commands. Leave existing application terminals alone. The runner chooses separate free ports and its browser/HTTP phases start and stop their own children.

```powershell
$env:DATASPHERE_PG_BIN = 'C:/Program Files/PostgreSQL/18/bin'
$env:DATASPHERE_TEST_PYTHON = (Resolve-Path 'ai-pipeline/venv/Scripts/python.exe').Path
$env:HYBRID_INTENT = 'off'
node scripts/test-run.cjs setup
if ($LASTEXITCODE -ne 0) { throw 'Setup failed: inspect the new run logs before continuing' }
```

Success prints `RUN_DIRECTORY=C:\...\artifacts\automated\<new-id>`. **Copy that exact new directory** into a variable, replacing the placeholder below:

```powershell
$testRun = 'C:\University\FYP\Project(DataSphere)\datasphere-ai\artifacts\automated\REPLACE-WITH-NEW-ID'
Get-Content (Join-Path $testRun 'resources.json')
```

`resources.json` contains only local synthetic test configuration and ownership information. Setup creates a new PostgreSQL data directory, two marked disposable databases (`datasphere_test_system`, `datasphere_test_business`), a synthetic dataset and a read-only role. It never resets the normal development database or `.pgtest`. The system database is deliberately reset by API test setup, after verifying its ownership marker. Do not run different phases concurrently against this same run: their fixtures reset shared synthetic records.

The runner supplies these environment **names**, with test-only values, without loading `backend/.env` as configuration:

| Purpose | Names |
| --- | --- |
| Ownership/evidence | `DATASPHERE_TEST_RUN_ID`, `DATASPHERE_TEST_RESOURCE_FILE`, `DATASPHERE_EVIDENCE_DIR` |
| Database target | `TEST_DB_HOST/PORT/NAME/USER/PASS`, `SYSTEM_DB_HOST/PORT/NAME/USER/PASS` |
| Synthetic source | `TEST_DEMO_DB_NAME`, `TEST_DEMO_RO_USER/PASS`, `DEMO_DB_HOST/PORT/NAME/ADMIN_USER/ADMIN_PASS`, `DEMO_RO_PASSWORD`, `EVAL_PG_DSN` |
| Local test identity/crypto | `JWT_SECRET`, `JWT_EXPIRY`, `ENCRYPTION_KEY`, `AI_SERVICE_SECRET`, `API_SECRET_KEY`, `INTERNAL_SERVICE_KEY` |
| Model isolation | `HYBRID_INTENT=off`, `MODEL_PRELOAD=false`, `LLM_FALLBACK=off`, `OPENAI_API_KEY` empty, `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1` |
| Mail capture/configuration | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `FRONTEND_URL`, `INVITATION_APP_URL` |
| Test controls | `NODE_ENV=test`, `TZ=UTC`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`, `RATE_LIMIT_IN_TESTS`, `ALLOWED_DB_HOSTS`, `BLOCK_SUPERUSER_CONNECTIONS`, `LOG_TO_FILE`, `LOG_TESTS` |
| Browser child services | `PORT`, `AI_SERVICE_URL`, `DATASPHERE_API_PROXY`, `CONTROLLED_AI_PORT`, `DATASPHERE_TEST_MAILBOX` |

Do not paste your development credentials into these commands. Tests that enable hybrid interpretation do so temporarily with mocked model responses; the application setting remains off.

## 3. Run all suites

Run sequentially from the root. Every command returns to the prompt on completion. An exit code of 0 means the command succeeded, except the model command where the JSON can explicitly say **NOT RUN**.

```powershell
node scripts/test-run.cjs final $testRun
$gateExit = $LASTEXITCODE
node scripts/test-run.cjs browser $testRun browser-final
$browserExit = $LASTEXITCODE
node scripts/test-run.cjs wire $testRun wire-final
$wireExit = $LASTEXITCODE
node scripts/test-run.cjs model $testRun model
$modelExit = $LASTEXITCODE
[pscustomobject]@{ Gate=$gateExit; Browser=$browserExit; Wire=$wireExit; ModelCommand=$modelExit }
Get-Content (Join-Path $testRun 'model\real-model.json')
```

These preserve each exit code independently; a later success does not erase an earlier failure. Reports are in `final`, `browser-final`, `wire-final`, `model` below `$testRun`. `final/verification.json` contains exact commands, working directories, UTC start/end, duration, exits and counts. The outer `*.command.json` files record browser/smoke execution. Gate logs are separate per component.

Evidence directories cannot be overwritten. To repeat a phase, pass a new label:

```powershell
node scripts/test-run.cjs final $testRun final-repeat-1
node scripts/test-run.cjs browser $testRun browser-repeat-1
node scripts/test-run.cjs wire $testRun wire-repeat-1
```

Do not add baseline + final totals together: they repeat the same cases. Keep browser scenarios and HTTP smoke groups separate from unit/API/component cases. The seven wire entries are **check groups with multiple assertions**, not seven independently collected test cases.

## 4. Run one component, one file or one named test

Use the same **root terminal** and active `$testRun`. The focused runner chooses the component working directory for you, verifies the owned cluster, supplies isolated configuration, writes a unique `focused-<component>-...` directory, logs output and preserves a failing exit code. Backend selection still runs migration/reset setup on the disposable system database.

```powershell
# Entire component; no pre-started application services needed.
node scripts/test-component.cjs $testRun backend
node scripts/test-component.cjs $testRun ai-pipeline
node scripts/test-component.cjs $testRun ai-training
node scripts/test-component.cjs $testRun frontend
node scripts/test-component.cjs $testRun build
```

Choose one of these file/named examples. Runner arguments are passed to Jest, pytest or Vitest respectively; paths are relative to the selected component:

```powershell
# Backend: real isolated PostgreSQL; inference mocked.
node scripts/test-component.cjs $testRun backend --runTestsByPath tests/auth.test.js
node scripts/test-component.cjs $testRun backend --runTestsByPath tests/auth.test.js -t 'lockout after 5 failures'

# Pipeline: real graph/parser/validator; model mocked.
node scripts/test-component.cjs $testRun ai-pipeline tests/test_intent_disabled.py
node scripts/test-component.cjs $testRun ai-pipeline tests/test_intent_disabled.py::test_disabled_mode_still_blocks_writes_before_generation

# Evaluation utilities; configured synthetic PostgreSQL for PG cases.
node scripts/test-component.cjs $testRun ai-training tests/test_evaluate_pipeline.py
node scripts/test-component.cjs $testRun ai-training tests/test_evaluate_pipeline.py -k 'test_schema_extraction_has_keys'

# Frontend: jsdom and service doubles, not a live browser/backend.
node scripts/test-component.cjs $testRun frontend src/__tests__/accessibility.test.jsx
node scripts/test-component.cjs $testRun frontend src/__tests__/accessibility.test.jsx -t 'keeps a busy confirmation open on Escape'
```

Success looks like a nonzero number of passing tests and exit 0. Check `command.json` and `output.log` in the printed `EVIDENCE_DIRECTORY`; Jest/Vitest write JSON, pytest writes JUnit XML. A typo selecting no tests is not a pass. The focused runner is for these commands, not arbitrary application startup. Avoid `--passWithNoTests`.

## 5. Headless and visible browser tests

These start the real React and Express apps on the run's ports with real synthetic PostgreSQL, **controlled AI HTTP responses** and local email capture. They stop child servers when Playwright exits. They are browser integration tests; they do not prove Qwen quality.

```powershell
# All scenarios, headless (default).
node scripts/test-component.cjs $testRun browser

# Open Chromium visibly. Keep this terminal open until completion.
node scripts/test-component.cjs $testRun browser --headed

# One file or one scenario by its actual title.
node scripts/test-component.cjs $testRun browser browser-tests/controlled-ai.spec.cjs
node scripts/test-component.cjs $testRun browser --grep 'responsive 360px'
node scripts/test-component.cjs $testRun browser --headed --grep 'clarification and blocked'
```

There is one worker and no automatic retry. To rerun a failure, copy its title into `--grep`; regex metacharacters have their usual meaning. Use a new focused evidence directory (automatic) rather than overwriting the failure. `--last-failed` is intentionally not the recommended approach because each run has a new output directory and therefore a different last-run cache.

Tests inspect 360/768/1440px layouts, wide-result scrolling, page overflow, CSV beyond the visible page, form labels, dialog focus containment/restoration, keyboard navigation, empty results, pending submission and a deterministic AI-service failure. Diagnostics are attached per scenario. A pass is not a complete accessibility certification. Screenshots are review evidence; no approved screenshot baseline exists.

## 6. Open reports, screenshots and traces

Set `$browserEvidence` to the browser phase or printed focused directory you want to inspect:

```powershell
$browserEvidence = Join-Path $testRun 'browser-final'
node node_modules/@playwright/test/cli.js show-report (Join-Path $browserEvidence 'html')
```

This starts a local HTML report viewer. Open its printed localhost URL; press **Ctrl+C** in this viewer terminal when finished. Its tests are already complete. For a screenshot or failed-test trace:

```powershell
Get-ChildItem (Join-Path $browserEvidence 'test-results') -Recurse -Filter '*.png'
Get-ChildItem (Join-Path $browserEvidence 'test-results') -Recurse -Filter 'trace.zip'
# Replace with an actual path returned above:
node node_modules/@playwright/test/cli.js show-trace 'C:\path\from\the\listing\trace.zip'
```

`show-trace` opens a viewer; close it when done. The HTML report also links screenshots, diagnostics and failure traces. Traces include synthetic test sessions; do not publish them as if they were credential-free documents. Preserve failure artifacts before another run. Frontend JSON is a test report; `frontend/dist` is the build output, not test evidence.

## 7. Understand the results

| Suite | Easy meaning | Real services/data | What green does not prove |
| --- | --- | --- | --- |
| Backend unit | A small helper/controller behaves as expected | Some files mock models/HTTP; crypto/helpers are local | A real model or full browser flow |
| Backend API/integration | A request goes through middleware/controllers and persistence | Real private PostgreSQL, migrations and usually read-only SQL; AI/SMTP mocked | Real mail delivery or Qwen accuracy |
| AI pipeline | Intent/linking/planning/SQL validation/retries follow expected rules | FastAPI TestClient in-process; synthetic schema, fake model/provider; some SQLite execution | Actual model answers or laptop inference latency |
| Training utilities | Datasets, notebook configuration and scoring tools work | Local fixtures/SQLite and synthetic PostgreSQL; gold/mock predictions | A newly trained model or benchmark accuracy |
| Frontend component | A page/component renders and reacts correctly | jsdom, mock ResizeObserver and service responses | Actual browser layout, pixels, real HTTP |
| Browser integration | A person can complete the asserted workflow | Chromium, real React/Express/PostgreSQL; AI and mail transport controlled | Fully real model end-to-end execution, exhaustive UI correctness |
| HTTP smoke | Services can communicate for a few critical paths | Express/Supertest to actual FastAPI HTTP and private PostgreSQL; model unloaded | Generated SQL quality; the Express ingress uses Supertest, not a separate public listener |
| Actual-model smoke | One known question returns independently checked rows | Only if cached Qwen+adapter and enough RAM are available | Broad semantic accuracy or stable performance across questions |
| Accessibility interactions | Selected labels, tabs, focus and keys behave correctly | Component assertions plus browser checks | A full WCAG/contrast/screen-reader audit; no axe scan is installed |
| Visual review | Screenshots can be inspected for clipping and overlap | Real Chromium screenshot files | Screenshot regression: there is no approved pixel baseline |

SQL that executes can still answer the wrong question. Model-quality evaluation needs expected answers, not just successful SQL. The actual-model script checks one count question only. It reports **NOT RUN** below 8 GiB free RAM; this is a blocker, not a passing metric. Do not remove its memory check to make a green report. Hosted CI must be verified from an actual CI execution, not just `.github/workflows/ci.yml`.

## 8. Stop and clean up safely

Let active test commands finish. If you need to interrupt, use **Ctrl+C** in their own terminal; do not stop every Node/Python/PostgreSQL process. Check that their allocated ports have closed before another browser phase. The database deliberately stays running between phases.

```powershell
node scripts/test-run.cjs cleanup $testRun
if ($LASTEXITCODE -ne 0) { throw 'Cleanup failed; inspect pg-stop.log' }
Get-Content (Join-Path $testRun 'resources.json')
```

Success records `cleaned_at`, stops **only that manifest's owned PostgreSQL cluster**, and retains its data directory and evidence. Do not reuse a cleaned run: start again with `setup`. No recursive deletion is required. Report viewers are separate: close their windows/press Ctrl+C yourself. Your ordinary application services remain your own.

## 9. Troubleshooting

- **Missing run ID / database marker mismatch:** use a fresh `setup` and its exact path. Never bypass the guard or point it at the normal database.
- **Evidence already exists:** use a new phase label or the focused runner.
- **Port occupied:** the runner uses new ports and refuses to reuse existing servers. Do not kill an unknown process; finish/clean up the previous test session, then create a new run.
- **Cannot start Python:** use the explicit interpreter path above. If the coding sandbox cannot launch a Windows Store interpreter, its tool needs permission for that launch; this is separate from a test assertion failure.
- **A red test:** read the first error and its source test, compare expected/observed, and identify app vs fixture vs configuration vs unavailable dependency. Keep the evidence. Do not weaken assertions or change application behavior just for a green result.
- **Warnings with exit 0:** retain them in logs. The current LangGraph pending-deprecation and Node color warnings did not fail the suites.
- **CI workflow exists:** this is configuration evidence only. This local audit does not create, push or trigger hosted CI.
