# Two core tests and five visible UI tests

These are **seven additional scenarios**, separate from the earlier audit's counts. They reuse the existing pytest/Jest/Playwright runners and ownership-checked disposable databases. No application business logic or real database records were changed to add these tests.

## Run automatically with one command

From the repository root in PowerShell, with the existing dependencies installed:

```powershell
node scripts/run-defence-tests.cjs
```

This creates a fresh disposable environment, runs both core tests and all five UI scenarios in a visible Chromium browser, saves reports, and stops its database afterward. No manual clicks, application startup, or copying a run directory are required. The process returns nonzero if tests or cleanup fail. Keep the terminal open until the printed summary; interrupting the process can prevent automatic cleanup. Setup failures are reported with the existing artifact logs.

Optional selections:

```powershell
node scripts/run-defence-tests.cjs ui
node scripts/run-defence-tests.cjs core
node scripts/run-defence-tests.cjs all --headless
```

The existing runner defaults to PostgreSQL 18 at `C:/Program Files/PostgreSQL/18/bin` and Python at `ai-pipeline/venv/Scripts/python.exe`. If your installation differs, set `DATASPHERE_PG_BIN` and `DATASPHERE_TEST_PYTHON` as shown below. The printed `REPORT_DIRECTORY` contains `automatic-defence-summary.json` and the component evidence directories. AI responses remain controlled test doubles; these runs do not benchmark actual Qwen inference.

## What each scenario proves

| ID | Source | Assertions and boundary |
| --- | --- | --- |
| CORE-01 | `ai-pipeline/tests/test_core_query_defence.py` | Actual rule linking, FK planning, SQL parsing/validation, one correction and correct aggregate answers for five synthetic datasets. Qwen returns predetermined bad/good SQL; final SQL executes in new in-memory SQLite databases. No model weights/network. |
| CORE-02 | `backend/tests/core-workflow.defence.test.js` | Five real Express/auth/PostgreSQL question requests return the independently checked count; browser-supplied DELETE is ignored; replay causes no additional inference/execution; Viewer/foreign-workspace calls are denied; a direct executor DELETE fails at PostgreSQL. AI transport mocked. |
| UI-01 | `browser-tests/ui-defence.spec.cjs` | Real login UI: wrong password, show/hide password, correct sign-in, sign-out removes session, protected route redirects after logout. |
| UI-02 | Same file | Schema column search, no-match state, FK reference, expand/collapse, unchanged-schema refresh and mobile keyboard navigation at 360/768/1440px; checks page overflow and captures screenshots. |
| UI-03 | Same file | Administrator fills the real Invite User form; required-field validation; local mail capture; acceptance rejects mismatched passwords and creates an Analyst; Administrator changes the role to Viewer, suspends/reactivates account; existing token reflects live permissions/status. No real email delivery. |
| UI-04 | Same file | Edit a real connection with blank password omitted; saved connection still works; deletion cancellation restores focus and preserves record; confirmed deletion soft-deletes it and denies subsequent schema access. |
| UI-05 | Same file | Ask with controlled AI, pin an insight, search/no-match, cancel/confirm deletion, filter real audit events, inspect the trace and download correctly filtered audit CSV. |

Browser scenarios use real Chromium/React/Express/private PostgreSQL. Only internal AI HTTP responses and email transport are controlled doubles. They do not prove actual Qwen accuracy, cold-start latency, SMTP delivery or exhaustive visual/accessibility correctness. Existing pin-cancellation focus failures in `controlled-ai.spec.cjs` are retained; these new scenarios do not remove those assertions.

## Timing checks

Both core scripts collect **five sequential samples** and enforce a **5,000 ms per-sample regression budget**:

- CORE-01 measures the graph call through linking/planning/correction/validation. Imports, fixture setup and later SQLite execution are outside that timer.
- CORE-02 measures a full local Supertest `/api/ask` request through auth, mocked inference, actual read-only PostgreSQL execution, auditing and saved response. Fixture setup and duplicate replay requests are outside those samples.

Each writes `core-01-timings.json` or `core-02-timings.json` in its printed evidence directory, including raw sample times, median, maximum and boundary. This is a small-fixture regression check, **not a load benchmark or a guarantee of production/Qwen performance**. A failed timing assertion should be investigated; do not silently raise the budget.

## Prepare once per demonstration session

Use Windows PowerShell. Dependencies were already installed and used during development of these scenarios. For installation/troubleshooting, see [QA_RUNBOOK.md](QA_RUNBOOK.md). Existing application services do not need to be stopped or manually started for the test environment.

```powershell
Set-Location 'C:\University\FYP\Project(DataSphere)\datasphere-ai'
$env:DATASPHERE_PG_BIN = 'C:/Program Files/PostgreSQL/18/bin'
$env:DATASPHERE_TEST_PYTHON = (Resolve-Path 'ai-pipeline/venv/Scripts/python.exe').Path
$env:HYBRID_INTENT = 'off'
node scripts/test-run.cjs setup
if ($LASTEXITCODE -ne 0) { throw 'Test setup failed' }
```

Copy only the full path printed after `RUN_DIRECTORY=` into a quoted string:

```powershell
$testRun = 'PASTE_THE_COMPLETE_NEW_DIRECTORY_PATH_HERE'
Test-Path (Join-Path $testRun 'resources.json')
```

If you already have an active, uncleaned `$testRun` from your earlier demonstration, you can use it instead of creating another. Never use a normal development database. Run commands sequentially: fixtures reset the disposable system records between scenarios.

## Run the two core scripts

```powershell
# SQL interpretation/linking, correction, validation and known answers.
node scripts/defence-tests.cjs $testRun CORE-01

# Real API/DB execution, request replay, permissions and write protection.
node scripts/defence-tests.cjs $testRun CORE-02
```

Each should report **1 passing test**, with five measured samples inside that test. Ten timing samples are not ten independent test cases. Core tests run in the terminal, not in a visible browser.

## Run the five UI scripts visibly

```powershell
node scripts/defence-tests.cjs $testRun UI-01 --headed
node scripts/defence-tests.cjs $testRun UI-02 --headed
node scripts/defence-tests.cjs $testRun UI-03 --headed
node scripts/defence-tests.cjs $testRun UI-04 --headed
node scripts/defence-tests.cjs $testRun UI-05 --headed
```

Each opens a separate visible Chromium session, prepares synthetic accounts and runs one workflow. The browser is closed and its child app services are stopped after the run. The owned database cluster remains running for subsequent commands. Main application services remain separate.

To pause and explain each action during your defence, use Inspector:

```powershell
node scripts/defence-tests.cjs $testRun UI-03 --debug
```

Use Inspector's step/resume controls. The additional UI suite disables its scenario timeout when `PWDEBUG` is active, allowing time for explanation. The scenario still runs real assertions; debug mode is not a passing result until execution completes.

## Run a group or all seven

```powershell
# Both terminal core tests.
node scripts/defence-tests.cjs $testRun core

# Five visible browser scenarios in one run.
node scripts/defence-tests.cjs $testRun ui --headed

# Both core tests, then five visible browser scenarios.
node scripts/defence-tests.cjs $testRun all --headed
```

`--headed`/`--debug` apply to the browser portion. Default browser mode is headless when neither is supplied. The wrapper continues independent selected groups after a failure and returns nonzero if any group failed. Read the summary table and per-group evidence; a later success does not erase an earlier failure.

## Reports and cleanup

Each component prints a unique `EVIDENCE_DIRECTORY` under `$testRun`. It contains the command/working directory/start/end/exit, a log and a JSON or JUnit report. Core timing JSON is alongside its component report. Browser evidence includes HTML, screenshots, diagnostics and failure traces; screenshots are review material, not approved pixel-regression baselines.

For browser HTML, copy that browser evidence directory:

```powershell
$browserEvidence = 'PASTE_THE_BROWSER_EVIDENCE_DIRECTORY'
node node_modules/@playwright/test/cli.js show-report (Join-Path $browserEvidence 'html')
```

Open the displayed localhost URL. Press Ctrl+C when finished with the report viewer. The controlled AI fixture does not implement recommendations, so suggestion requests can show a recorded 502 while manual questions still work; that boundary is unchanged.

After all demonstrations:

```powershell
node scripts/test-run.cjs cleanup $testRun
```

This stops only that manifest's owned cluster and retains evidence. A cleaned manifest cannot be reused; create a new run for the next session.

## Verified execution on 22 October 2026

Run directory: `artifacts/automated/20261022T053503727Z-be9110`. Application commit: `3216d160d8398306fac1939c33f6846bada21e05` plus the existing working tree and these additional test files. The final `all --headed` command passed both core tests and all five browser scenarios. Counts are **2 unit/integration cases plus 5 browser scenarios**, not seven new Qwen benchmarks.

| Selected final evidence directory | Result |
| --- | --- |
| `focused-ai-pipeline-1792647804721-b2c2` | CORE-01: 1 passed; five graph timings, median 13.180 ms, maximum 51.084 ms |
| `focused-backend-1792647810814-038f` | CORE-02: 1 passed; five local request timings, median 32.272 ms, maximum 111.904 ms |
| `focused-browser-1792647814784-c5f6` | UI-01 through UI-05: 5 passed, 0 failed/skipped/flaky; visible Chromium, about 33 seconds including runner overhead |

An initial browser attempt had four passes and one timeout caused by this new test's exact label locator on the invitation role dropdown. It was corrected to the actual accessible combobox role/name. The failure screenshot and trace remain in `focused-browser-1792647644771-211c`; no application behavior or assertion was removed. Earlier focused core reruns are retained but not added to final totals. Existing audit results and known failures in the older browser suite are separate.

The run's `defence-summary.json` links the selected reports and timing evidence. Only the newly created verification cluster is cleaned after execution; the user's separate demonstration cluster and normal application services are left alone.
