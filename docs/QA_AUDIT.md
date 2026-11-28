# DataSphere AI: current automated testing audit

Audit date: **22 October 2026, Asia/Karachi**. Raw timestamps below use UTC (the local early-morning run falls on 21 October UTC). This is a fresh execution against the current dirty working tree, not a replay of the earlier report.

**Result:** 1,219 unit/API/component cases passed; the production frontend build passed. The latest browser execution has **8 passed and 3 failed out of 11 scenarios**. All three failures reproduce one application accessibility defect: cancelling the real pin dialog loses keyboard focus. Seven real-FastAPI smoke check groups passed. Actual-Qwen HTTP testing is **NOT RUN** because of insufficient free RAM. Hosted CI execution remains unverified.

Evidence root: [`artifacts/automated/20261021T224027976Z-43ebc5`](../artifacts/automated/20261021T224027976Z-43ebc5/). Start with [`qa-evidence.json`](../artifacts/automated/20261021T224027976Z-43ebc5/qa-evidence.json), [`qa-test-cases.json`](../artifacts/automated/20261021T224027976Z-43ebc5/qa-test-cases.json), and the [PowerShell runbook](QA_RUNBOOK.md).

## A. Repositories, components and test locations

### Actual Git repositories

| Repository | Local Git root | Branch/current commit | Purpose and status |
| --- | --- | --- | --- |
| DataSphere AI | `C:\University\FYP\Project(DataSphere)\datasphere-ai` | `feat/60-percent` / `3216d160d8398306fac1939c33f6846bada21e05` | Application monorepo, already substantially dirty at the start. Existing changes preserved. |
| BIRD Mini-Dev | `C:\University\FYP\Project(DataSphere)\datasphere-ai\ai-training\data\raw\bird-mini-dev\mini_dev` | `main` / `b3d4bcbbae9a96934ad812551eb400c7a3b23c12` | Separate third-party benchmark checkout, clean. Nested on disk, **not a Git submodule** and not a separate DataSphere application service. |

The root has no `.gitmodules`; `git submodule status` is empty. The nested checkout has no tracked entries/gitlink in the application repository. The workspace parent, `.venv`, `.pgtest`, reports and notebooks are not additional application repositories. Discovery found no `AGENTS.md` in the traversed project source or checked ancestors. Runtime/cache/dependency directories were excluded from recursive source discovery; there were no discovery errors in the final scan. See [`repository-inventory.json`](../artifacts/automated/20261021T224027976Z-43ebc5/repository-inventory.json).

### Folders inside the application repository

All rows below share the application's Git root, branch and commit above. Their absolute paths are that root plus the listed folder.

| Component | Purpose | Test locations/configuration | Entry points/framework, installed version | Dependencies and boundary |
| --- | --- | --- | --- | --- |
| Root orchestration | Disposable environment, combined gate, browser and HTTP smoke | `scripts/test-run.cjs`, `scripts/verify.mjs`, `scripts/smoke-wire.cjs`, `scripts/real-model-smoke.cjs`; `playwright.config.cjs` | Root `test` → verify; `verify` → verify with build; `test:browser`; `smoke:wire`; Playwright **1.64.1** | Prefer the isolated runner over bare scripts; Chromium headless **156.0.8078.4**, revision 1248 |
| `backend` | Express API, auth/RBAC, connections, SQL execution, conversations, insights, invitations, audits | `backend/tests`; Jest config in `backend/package.json`; `jest.hybrid.config.cjs`, `jest.recommendations.config.cjs`; setup in `tests/setup` | `npm.cmd test` → Jest **30.5.2** `--runInBand`; Supertest **7.3.1** | Private PostgreSQL **18.3**, real migrations/persistence/SQL; AI and mail transport mocked. Some files are isolated unit tests with ORM doubles. |
| `ai-pipeline` | Rule intent, optional hybrid IR, schema linker/planner, SQL generation/validation/retry, readiness/recommendations | `ai-pipeline/tests`; `pytest.ini`; `tests/conftest.py`; `requirements-test.txt` | Existing venv Python **3.13.14**, pytest **9.1.1** | FastAPI **0.115.0**, Pydantic **2.13.4**, SQLGlot **30.22.0**, LangGraph **1.1.10**, torch **2.11.0**; fake model/provider, synthetic metadata; selected SQLite fixture execution |
| `ai-training` | Dataset preparation, notebook/retraining-kit validation, execution-result scoring utilities | `ai-training/tests/test_evaluate.py`, `test_evaluate_pipeline.py`, `test_retrain_kit.py` | Same Python/pytest environment; `python -m pytest tests -q -ra` | psycopg **3.3.6**, synthetic PostgreSQL via `EVAL_PG_DSN`, existing read-only SQLite/gold/mock evaluation fixtures; no new training |
| `frontend` | React screens, route guards, tables/charts/export, history and administration UI | `frontend/src/__tests__`; `src/test/setup.js`; `vite.config.js` | `test` → Vitest **2.1.9**; Testing Library React **16.3.3**, jest-dom **6.9.1**; jsdom **25.0.1**; Vite **5.4.21** build | jsdom, mock ResizeObserver/browser download functions and service doubles; no live backend for component suite |
| `browser-tests` | User workflows with real UI/API/SQL and controlled inference | `browser-tests/controlled-ai.spec.cjs`; root Playwright config; controlled servers in `scripts/browser-*` | Playwright above; one worker, retries **0**, `reuseExistingServer:false` | Real React/Express/private PG; controlled AI HTTP and local mail capture; screenshots/traces and browser diagnostics |

Runtime inventory also records Node **24.11.1**, npm **11.6.2**, Express **4.22.1**, pg **8.20.0**, Sequelize **6.37.8**, React **18.3.1**, transformers **5.8.0** and peft **0.19.1**. These are installed versions, not just manifest ranges. Raw `npm-dependencies-*.log`, `python-dependencies.log`, `node-version.log`, `python-version.log` and `postgres-version.json` are retained at the evidence root. Backend npm inventory noted two extraneous installed packages; dependencies were not reinstalled during this audit.

The BIRD checkout contains evaluation CLI scripts and `live_sql_bench_sqlite/evaluation/test_utils.py`. Its `test_case`/`test_case_default` functions are benchmark helpers requiring predictions, solution SQL, database/connection and conditions; they are not a configured standalone DataSphere pytest suite. Its `requirements.txt` is a macOS ARM conda environment export. **That separate benchmark was not executed:** no selected prediction artifact and isolated benchmark target were configured. No provider credentials, downloads, CRUD benchmark runs or benchmark scores are claimed. The application training-utility suite was executed independently.

### Safety and source identity

Before execution, setup/teardown were inspected: backend global setup deliberately drops/recreates `public`, fixture reset truncates synthetic records, the legacy migration suite creates/drops a uniquely named database, and the business seeder recreates demo tables. These were run only inside a newly created private cluster with ownership markers. A name containing `test` alone is not treated as authorization: the runner verifies the PostgreSQL data directory and database marker; destructive backend setup verifies the target name and marker again.

Run-created PostgreSQL port was **60240**, frontend **60241**, backend **60242**, controlled AI **60243**. Database names were `datasphere_test_system` and `datasphere_test_business`. They contain only synthetic fixtures. The seeder verifies a read-only role. Backend `.env` was not used as the test database target; model preload/external fallback were disabled and mail was captured, not delivered.

No application business logic was edited for this audit. The source comparator found **162 application source files unchanged** from the passing gate to evidence synthesis. Commit identity alone is insufficient because many files are uncommitted. The tested working-tree SHA-256 aggregates are:

- Gate (`baseline/source-fingerprint.json`): `acc659435e2c409d2f07207b622750bd78987aa2fc635dac14440e523946fa48`.
- Latest browser (`browser-reviewed/source-fingerprint.json`): `c7f772cc760af8c754e0650817aae30af105d85567cf6227236756d47da58b69`.

The fingerprints differ because test fixtures, tests, helpers and audit documentation were added/updated. The full gate's application source did not change, so its passing suites were not needlessly repeated. Initial status is retained in `initial-git-status.log`.

## B. How the testing architecture works

Think of a unit test as checking one small part, an integration test as checking connected parts, and a browser test as driving the application as a user would. Each needs a different explanation of what is real:

| Type | What a pass means here | Real services/database | What it does not establish |
| --- | --- | --- | --- |
| Unit | A named helper, validation rule, cache, controller branch or state transition matches the example | Local code; dependencies such as model/ORM/HTTP may be replaced | A complete live user workflow |
| API/integration | Express middleware/auth/controllers work with real migrations/persistence and selected SQL execution | Private PostgreSQL; requests usually enter through Supertest; AI/SMTP doubles | Real Qwen output, real mail delivery, production deployment/configuration |
| AI graph/TestClient | Real intent/linking/planning/AST validation/retry/cancellation follows a known injected model output | In-process FastAPI TestClient, synthetic schemas; some local SQLite | Natural-language accuracy or real cold-start/token latency |
| Frontend component | UI state, permissions, service calls, chart settings, labels and interactions behave in jsdom | Real React components; backend/services and layout primitives mocked | Real browser geometry/pixels or network integration |
| Browser integration | Chromium drives the real frontend and Express API, authenticates, stores history and executes read-only SQL | Real private PG; controlled AI HTTP and captured email | Fully real model end-to-end testing; Qwen generation and Python validation are not in this browser boundary |
| HTTP smoke | Critical real Express → FastAPI HTTP paths and audit persistence connect correctly before inference | Actual Uvicorn/FastAPI, Express/Supertest, private PG; model unloaded | Generated SQL quality; Express ingress is Supertest, not a separate public listener |
| Model-quality/evaluation | Scoring tools correctly compare rows/order/multisets and handle fixtures | Gold/mock predictions, SQLite/private PG | A trained model's measured accuracy. Successful execution alone can still produce the wrong answer. |
| Accessibility interactions | Selected focus, Tab/Escape, tab arrows, labels and visible focus meet explicit assertions | jsdom plus real browser checks | Full WCAG compliance, axe scanning, screen-reader or contrast certification |
| Visual inspection/regression | Eight captured images were visually inspected for the listed states | Actual Chromium PNG files | No approved baseline or pixel comparison exists; these are review evidence, not passing visual regression tests |

The ordinary suites do not load Qwen. Enabled-hybrid tests explicitly enable the optional path with fake structured interpretation, then restore state. Rule-only tests verify the default/off behavior. **This audit preserves the user's disabled AI intent setting.** SQL generation in the actual application still uses Qwen; mocked tests do not remove that requirement. A passing default/off test is not evidence that an older independently running server process was restarted with new configuration.

## C. Feature-to-test matrix and requirement traceability

The full requested seven-column matrix, with actual test names, dependency boundaries and separate positive/negative/permission/boundary gaps, is [QA_COVERAGE.md](QA_COVERAGE.md). It covers authentication, invitations, lockout, isolation, connections/schema, intent/hybrid-off mode, SQL safety and cancellation, recommendations, histories, charts/tables/export, Saved Insights, administration and accessibility. The [49-file inventory](../artifacts/automated/20261021T224027976Z-43ebc5/test-file-inventory.md) and [1,230-entry catalogue](../artifacts/automated/20261021T224027976Z-43ebc5/qa-test-cases.json) list all selected application cases plus 11 browser scenarios. Matrix rows overlap and must not be summed.

Requirement mapping is **unverified for the current updated requirements**. The historical run preserves original SDD Chapter 2 excerpts and a PDF hash in `20261018T183044334Z-ecd3ec/requirements-source.json`; the complete extraction is unavailable in this final inventory. This audit does not promote old IDs into new requirements. Historical meanings include FR1.6 = password recovery, FR6.5 = raw dataset export and FR10.2 = role enforcement. They must not be relabeled as unrelated features. Password recovery, OAuth and Remember me were not found as implemented workflows. Mongo-shaped history compatibility is not proof of a live MongoDB connector. No new FR IDs were invented for conversations, invitations, readiness or hybrid intent.

## D. Commands and execution order

The [runbook](QA_RUNBOOK.md) has one-time installation, safe daily setup, every component, one file/one name, headed/headless browser runs, HTML/screenshots/traces, repeats and cleanup. All safe phase commands below run from one **PowerShell terminal at the application root**; the runners choose each component working directory. No ordinary application service needs to be pre-started.

```powershell
Set-Location 'C:\University\FYP\Project(DataSphere)\datasphere-ai'
$env:DATASPHERE_PG_BIN = 'C:/Program Files/PostgreSQL/18/bin'
$env:DATASPHERE_TEST_PYTHON = (Resolve-Path 'ai-pipeline/venv/Scripts/python.exe').Path
$env:HYBRID_INTENT = 'off'
node scripts/test-run.cjs setup
# Set $testRun to the exact NEW RUN_DIRECTORY printed by setup.
node scripts/test-run.cjs final $testRun
node scripts/test-run.cjs browser $testRun browser-final
node scripts/test-run.cjs wire $testRun wire-final
node scripts/test-run.cjs model $testRun model
node scripts/test-run.cjs cleanup $testRun
```

The audited run above has already been cleaned; do not reuse its manifest. Check `$LASTEXITCODE` after each phase as shown in the runbook; a later command must not hide an earlier failure. The actual-model JSON may say NOT RUN even when its prerequisite-check command exits 0.

The actual fresh commands were `setup`, `baseline`, four browser attempts with retained labels (`browser-initial`, a focused runner, `browser-final`, `browser-reviewed`), `wire ... wire-final`, `model ... model`, selected focused commands, `cleanup`, then read-only evidence synthesis. Only **baseline** contributes the unit/API/component totals and only **browser-reviewed** contributes final browser totals. `baseline` ran the same complete `verify.mjs --build` gate used by `final`. Earlier attempts and selected reruns are not added together.

Exact child commands and component working directories are in `baseline/verification.json`. For example: backend invokes Node's npm CLI with `test -- --silent --json ... --coverage ...`; AI invokes the explicit venv interpreter with `-m pytest tests -q --junitxml=...`; training adds `-ra`; frontend invokes `test -- --reporter=dot --reporter=json --outputFile=...`; browser invokes `node_modules/@playwright/test/cli.js test`. JSON records retain actual paths without command-string quoting ambiguity.

All test environment-variable **names** and safe test settings are documented in the runbook. Real credentials/tokens and remote URL secrets are not reproduced. The test runner inherits a dedicated synthetic environment, not the normal development connection settings. Plain `npm` hit a PowerShell execution-policy restriction during tool discovery; `npm.cmd` works, so the runbook uses `.cmd` wrappers without changing global policy. The coding sandbox needed its approved interpreter/process launch permission for the existing Windows Python environment; this is separate from an assertion failure.

## E. Fresh results

### Selected complete gate and latest browser/smoke

All rows refer to application commit/dirty tree above. Start times/durations below are UTC/wall-clock, including runner overhead. No tests in the selected complete gate were skipped.

| Suite | UTC start on 21 October | Duration | Passed / failed / skipped / collected | Exit | Evidence / dependency boundary |
| --- | --- | ---: | --- | ---: | --- |
| Backend unit/API | 22:41:16.741 | 44.6 s | **478 / 0 / 0 / 478** | 0 | `baseline/backend.json`, `backend.log`; real private PG, AI/SMTP mocked |
| AI pipeline | 22:42:01.303 | 9.5 s | **492 / 0 / 0 / 492** | 0 | `baseline/ai-pipeline.xml`, `.log`; real graph/parser, fake model |
| Training/evaluation utilities | 22:42:10.791 | 13.9 s | **68 / 0 / 0 / 68** | 0 | `baseline/ai-training.xml`, `.log`; synthetic PG/SQLite, mock/gold predictions |
| Frontend unit/component | 22:42:24.663 | 57.7 s | **181 / 0 / 0 / 181** | 0 | `baseline/frontend.json`, `.log`; jsdom/service doubles |
| **Unit/API/component total** | 22:41:16–22:43:22 | — | **1,219 / 0 / 0 / 1,219** | — | Selected gate only |
| Frontend production build | 22:43:22.408 | 9.0 s | Build passed; not a test-case count | 0 | `baseline/frontend-build.log` |
| Browser integration | 22:52:40.190 | 92.9 s command / 92.1 s Playwright | **8 / 3 / 0 / 11**, zero flaky/retries | **1** | `browser-reviewed/playwright.json`, `.log`, `html/index.html`; real app/PG, controlled AI |
| Real-FastAPI HTTP smoke | 22:54:19.352 | 28.5 s command | **7/7 check groups**, one smoke execution | 0 | `wire-final/wire-smoke.json`, `.log`; model unloaded |
| Actual-Qwen HTTP preflight | 22:54:48.109 | about 0.2 s | **NOT RUN**, no quality metric | 0 for preflight | `model/real-model.json`; **881,983,488 bytes (~0.82 GiB) free RAM**, requires 8 GiB |
| Hosted CI | — | — | **NOT RUN / execution unverified** | — | Workflow inspected; no accessible local execution record/`gh` CLI; no push/trigger performed |
| Separate BIRD benchmark | — | — | **NOT RUN** | — | No selected prediction artifact and isolated benchmark target configured; separate environment export |

Jest coverage for instrumented/loaded backend files is **94.58% lines, 85.56% branches** (`baseline/coverage/coverage-summary.json`). This is not total application feature coverage; no Python/frontend coverage percentage was fabricated.

### Focused runner verification (excluded from totals)

| Selection, from root via `scripts/test-component.cjs` | Actual result | Evidence directory suffix |
| --- | --- | --- |
| `backend --runTestsByPath tests/auth.test.js -t 'lockout after 5 failures'` | 1 passed, 30 not selected/skipped, exit 0; 5.6 s | `focused-backend-1792623338012-ec50` |
| `ai-pipeline tests/test_intent_disabled.py` | 6 passed, exit 0; 5.5 s | `focused-ai-pipeline-1792623343876-5c54` |
| `ai-training tests/test_evaluate_pipeline.py -k 'test_schema_extraction_has_keys'` | 1 passed, 3 deselected, exit 0; 1.9 s | `focused-ai-training-1792623349702-7283` |
| `frontend src/__tests__/accessibility.test.jsx` | 4 passed, exit 0; 6.3 s | `focused-frontend-1792623351949-6371` |
| `frontend src/__tests__/accessibility.test.jsx -t 'QA_EXPECTED_ZERO_SELECTION'` | Intentional runner check: Vitest child exits 0 with all 4 skipped; wrapper correctly returns **1**, not a pass | `focused-frontend-1792623441165-c8f0` |

Each focused directory records the full command, working directory, start/end, counts, child exit, wrapper exit and output. A skipped selection is not silently promoted to green. The earlier focused browser run also returned its failing exit 1 correctly. Visible/headed execution is documented but was not launched during this audit; actual browser runs were headless.

### Historical claims investigated separately

| Earlier claim | Independently inspected supporting artifact | Finding |
| --- | --- | --- |
| 1,018 cases | `20261018T183044334Z-ecd3ec/final/verification.json` and its JSON/JUnit component reports | Historical 436 backend + 360 pipeline + 68 training + 154 frontend = 1,018; final gate 18 October 18:46:00–18:49:21 UTC, same commit plus an earlier dirty tree. **Not fresh results.** |
| Six browser scenarios | That run's `browser-final/playwright.json` and command record | Six passed, zero failed/skipped/flaky; three attached PNG artifacts still exist; 18 October 18:49:45–18:51:12 UTC. Current source required the locator correction described below. |
| Seven HTTP smoke assertions | That run's `wire-final/wire-smoke.json` and command record | Seven recorded **check groups containing multiple assertions**, one smoke invocation; 18 October 18:51:13–18:51:26 UTC. Do not count them as seven independently collected pytest/Jest cases. |
| Actual Qwen NOT RUN | That run's `model/real-model.json` | Verified historical preflight blocker: about 1.06 GiB free, below 8 GiB; no generated answer/quality score. |
| Hosted CI NOT RUN | Historical summary and current `.github/workflows/ci.yml` | Local NOT RUN statement/configuration found; hosted execution not independently verified. A workflow file does not prove a hosted pass. |

Historical SHA-256 artifact hashes are preserved in `qa-evidence.json`; raw commands, timestamps, failures, original browser traces and screenshots remain in their original run. They were not overwritten by this execution. Other recent files under `reports/hybrid-intent-20261022` describe earlier focused work and a live timeout; they are not used for this audit's passing totals or model-quality claims.

## F. Failures, improvements, gaps and blockers

### Reproduced application defect: pin cancellation loses focus

**Expected:** open Pin to Saved Insights by keyboard, Tab/Shift+Tab stays inside the modal, Escape closes it and restores focus to the same pin button so keyboard users can continue.

**Observed:** focus containment and Escape dismissal work, but afterward `document.activeElement` is **BODY**, and the original button reads **Retry pin**. Reproduced at **360, 768 and 1440px**. The three responsive scenario failures represent **one shared application defect**, with a related misleading cancellation label, not three separate defects. The final run's only errors are the retained focus-restoration assertions.

Relevant application code (unchanged): `frontend/src/components/shared/useDialogFocus.js` restores the trigger during modal cleanup; `frontend/src/components/charts/ChartView.jsx` disables that trigger while pinning and treats a rejected/cancelled pin promise as an error; `frontend/src/pages/ChatPage.jsx` rejects that promise on cancellation. The disabled-trigger timing is a source-supported explanation; exact observed focus/label values are in each `pin-cancel-<width>` attachment and `browser-diagnostics-summary.json`.

No business-logic fix or assertion removal was made. A simple shared-modal component harness passes, demonstrating why a component-only pass is insufficient for this real asynchronous workflow. The browser uses the original DOM element identity when checking restoration, so its dynamic accessible-name change cannot create a false focus failure. The assertion is soft only to allow Users/Audit layout checks to finish; it **still fails the scenario and command**.

### Test/setup corrections and added coverage

- Existing browser helper `getByLabel('Question')` matched both the Question textbox and the newer Suggested questions region. It now targets the exact textbox role/name. Original `browser-initial` result: **2 passed / 9 failed**, with logs/screenshots/traces retained. This was a test locator defect, not an application input failure.
- New administration layout check initially matched both invitation and membership tables. It now scopes the assertion to the named Workspace members/Audit events region; no assertion was dropped. Earlier attempts remain in `focused-browser-...` and `browser-final`.
- Added **five browser scenarios**: one responsive workflow at each of three widths, a pending/duplicate/service-failure workflow, and an empty-success/no-export workflow. Controlled AI fixtures add known read-only wide/empty queries, a deterministic delay and a synthetic 503; no runtime application endpoint was changed.
- Responsive checks verify 60 actual PostgreSQL rows, 50/10 pagination, a CSV containing all 60 rows on the second page, a long value, local horizontal scrolling, visible focus, no document-level horizontal overflow, mobile drawer focus, pin dialog keyboard behavior, Users and Audit layouts. Existing scenarios retain auth/RBAC/isolation, real-count oracle, insights/rerun, private-history restoration without execution, invitations and zero-SQL logging for CLARIFY/BLOCKED.
- Added per-scenario diagnostics for uncaught JS errors, console errors and failed requests. Added the focused runner and zero-executed-test guard; existing assertions/timeouts were not weakened. No new dependency was installed.

### Browser/visual findings and scope

The latest run had **zero uncaught JavaScript exceptions**. Twelve recommendation requests returned 502 because the existing controlled AI service deliberately has no `/recommendations` implementation. The frontend displayed its recoverable suggestion failure and manual question submission still worked. Two foreign-workspace schema 404s and the one injected ask 502 were expected assertions. These captured errors are not silently described as a clean network log; no other request-failure category appeared. Recommendation success/races/grounding are covered in separate deterministic unit/component tests, not a real recommendations browser success here.

Eight actual screenshots were inspected with the local image viewer: wide results at all three widths, mobile pin dialog, mobile Users/Audit, tablet schema and desktop Audit. Controls/dialog footer fit in those captured states, focus outline is visible, and long/wide content stays in local scroll containers. The chat composer and result viewport require vertical scrolling; screenshots do not prove all scroll positions. The desktop SECURITY badge wraps across two lines (minor readability issue). See `visual-review.json` for exact image paths and observations.

No approved screenshot baseline, pixel-diff comparison, automated axe scan, full contrast audit or screen-reader assessment was performed. Browser layout assertions and eight visual inspections are separate evidence types. Chromium headless was the only browser engine exercised.

### Remaining limitations/blockers

- **Actual Qwen:** memory preflight did not pass. No additional model was loaded, downloaded or trained, and no actual model latency/accuracy score is claimed. Mock/gold evaluation scores are not substituted for model quality.
- **Hosted CI:** configured jobs were inspected but not executed or confirmed through a hosted record. Local source is dirty and partly untracked; no commit/push was made.
- **BIRD benchmark:** no prepared prediction/isolated benchmark database configuration for that independent checkout; its environment export is not this Windows test environment. No CRUD benchmark was pointed at existing data.
- **Database authentication/TLS:** private PG uses trust for test isolation; the suite tests failure mappings and encrypted storage, but does not establish actual SCRAM password rejection or cloud certificate behavior.
- **Feature scope:** no implemented password recovery, OAuth or Remember me flow found; no live MongoDB/MySQL connector demonstrated. No complete cross-browser, multi-tab, distributed load/failover or huge-schema/result performance audit.
- **Requirements:** current updated requirements-to-case mapping is unverified. Historical original SDD excerpts are preserved as historical evidence, not a complete current requirements audit.

## G. Deliverables and evidence navigation

| Deliverable | Path |
| --- | --- |
| Beginner commands and explanations | [`docs/QA_RUNBOOK.md`](QA_RUNBOOK.md) |
| Full feature matrix | [`docs/QA_COVERAGE.md`](QA_COVERAGE.md) |
| Safe per-component/file/name runner | [`scripts/test-component.cjs`](../scripts/test-component.cjs) |
| Read-only report synthesis | [`scripts/qa-evidence.cjs`](../scripts/qa-evidence.cjs) |
| Existing isolation runner | [`scripts/test-run.cjs`](../scripts/test-run.cjs) |
| Fresh machine summary, commands, counts and source identity | [`qa-evidence.json`](../artifacts/automated/20261021T224027976Z-43ebc5/qa-evidence.json) |
| Every selected case/name/status | [`qa-test-cases.json`](../artifacts/automated/20261021T224027976Z-43ebc5/qa-test-cases.json) |
| Collected file counts | [`test-file-inventory.md`](../artifacts/automated/20261021T224027976Z-43ebc5/test-file-inventory.md) |
| Repository branch/commit/status inventory | [`repository-inventory.json`](../artifacts/automated/20261021T224027976Z-43ebc5/repository-inventory.json) |
| Gate logs, JSON, JUnit and coverage | [`baseline/`](../artifacts/automated/20261021T224027976Z-43ebc5/baseline/) |
| Latest browser HTML report | [`browser-reviewed/html/index.html`](../artifacts/automated/20261021T224027976Z-43ebc5/browser-reviewed/html/index.html) |
| Screenshots and three failure traces (`trace.zip`) | [`browser-reviewed/test-results/`](../artifacts/automated/20261021T224027976Z-43ebc5/browser-reviewed/test-results/) |
| Browser errors and observed focus/label | [`browser-diagnostics-summary.json`](../artifacts/automated/20261021T224027976Z-43ebc5/browser-diagnostics-summary.json) |
| Actual image review record | [`visual-review.json`](../artifacts/automated/20261021T224027976Z-43ebc5/visual-review.json) |
| HTTP smoke / actual-model status | [`wire-final/wire-smoke.json`](../artifacts/automated/20261021T224027976Z-43ebc5/wire-final/wire-smoke.json), [`model/real-model.json`](../artifacts/automated/20261021T224027976Z-43ebc5/model/real-model.json) |
| Retained earlier failures | `browser-initial/`, `focused-browser-1792622710601-3769/`, `browser-final/` under the same evidence root |
| Cleanup evidence | [`resources.json`](../artifacts/automated/20261021T224027976Z-43ebc5/resources.json), [`cleanup-verification.json`](../artifacts/automated/20261021T224027976Z-43ebc5/cleanup-verification.json), `pg-stop.command.json`, `pg-stop.log` |

Every phase's `*.command.json` records the exact command/argument array, working directory, UTC start/end and exit. Logs/trace files are retained even for failures. The historical report was not overwritten. Evidence includes synthetic session tokens in traces/local mail capture; it is local test evidence, not a claim of credential-free public artifacts.

## H. Cleanup status

Cleanup completed at **2026-10-21T22:58:09.906Z**. Only this run's owned PostgreSQL cluster was stopped. Verification at 22:59:36 UTC found **60240/60241/60242/60243 closed** on `127.0.0.1`. The stopped cluster/database files and test artifacts were retained; no recursive deletion was required. The migration test records creation/deletion of its own random temporary database in `baseline/resource-events.jsonl`.

Existing backend and AI listeners on `127.0.0.1:5000` and `:8000` remained running and were not restarted or killed. No listener answered on `127.0.0.1:5173` at that final check; this is a port observation, not a claim about IPv6 or every frontend process. No HTML/trace report viewer was left running by the audit. Normal development databases and existing `.env` files were not reset or changed. Start a new `setup` for your next session; the cleaned manifest is intentionally refused by further test/reset commands.
