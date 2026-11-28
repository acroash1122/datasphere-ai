# DataSphere AI automated test report

Run: `20261018T183044334Z-ecd3ec`, 18 October 2026, Asia/Karachi. Artifact timestamps use UTC. Branch: `feat/60-percent`; commit: `3216d160d8398306fac1939c33f6846bada21e05`. Tests included the existing, substantially modified working tree; this is not a clean-commit result.

Evidence root: [timestamped run](../artifacts/automated/20261018T183044334Z-ecd3ec/). Machine-readable results: [summary.json](../artifacts/automated/20261018T183044334Z-ecd3ec/summary.json). Exact setup and reproduction: [TESTING.md](TESTING.md).

## 5.5.1 Automated Testing Strategy

Inspection preceded execution. Existing API, pipeline, evaluation-utility and component tests were retained. A dedicated PostgreSQL cluster, two new databases, synthetic data, separate service ports and database ownership markers isolated setup/reset hooks from the application and the existing `.pgtest` cluster. No real invitation was sent and no external inference provider was contacted.

The initial complete gate ran before assertion changes. Failures were retained and classified. Coverage and existing case names identified one important missing branch: an oversized conversation analysis envelope. A focused API regression now verifies the implemented 503 response, `history_saved:false`, pending persistence state and replay without repeated inference/execution. Existing coverage for other high-risk behavior was reused.

Browser integration with controlled AI exercised real authentication, role enforcement, storage and read-only SQL. A separate actual-FastAPI HTTP smoke exercised pre-inference decisions. Actual Qwen inference was assessed independently and is NOT RUN. These boundaries and evaluation-utility tests are not combined into model-quality metrics.

## 5.5.2 Automation Tools and Environment

| Item | Observed environment/boundary |
| --- | --- |
| Runtime | Windows; Node 24.11.1; npm 11.6.2; Python 3.13.14; PostgreSQL 18.3 |
| API | Jest/Supertest, Express/Sequelize, real private PostgreSQL; deterministic AI and SMTP doubles |
| AI pipeline | pytest/FastAPI TestClient, deterministic generator/loader/provider doubles; real parsing, validation and graph logic |
| Training utilities | pytest, synthetic PostgreSQL and existing read-only SQLite fixtures; mock/gold generation and scoring |
| Frontend | Vitest/Testing Library/jsdom with service doubles, two workers; unchanged assertions/timeouts |
| Browser | Existing Playwright Chromium, one worker, zero retries; real local frontend/backend/database, controlled internal AI HTTP and local email capture |
| Build | Vite production build |
| Database isolation | Private cluster port 62032; frontend 62033; backend 62034; controlled AI 62035; system/business databases newly created within that cluster |
| External services | SMTP delivery disabled; external inference disabled; no weight download or training |

Version/dependency inventories, initial Git status and exact commands are saved at the evidence root. `final/source-fingerprint.json` records SHA-256 hashes of the actual working-tree content tested. Coverage describes files loaded by Jest: **94.22% lines, 85.12% branches**; it is not a universal application coverage claim. Python/frontend coverage plugins were not introduced solely to produce a percentage.

No applicable `AGENTS.md` was found in the repository or checked workspace ancestors. The setup inventory includes the evidence instrumentation added before baseline execution; the underlying application assertions were unchanged for that baseline.

## 5.5.3 Automated Test Cases

Every discovered test has a named expected assertion, observed status and evidence artifact in [test-cases.json](../artifacts/automated/20261018T183044334Z-ecd3ec/test-cases.json). The following matrix groups the requested risks; passing a group covers the listed implemented behaviors, not every original SDD feature.

| Behavior / expected assertion | Observed outcome | Evidence suite/source |
| --- | --- | --- |
| Registration creates workspace/Admin; invalid credentials, suspension and five-failure lockout are enforced | Passed | `backend/tests/auth.test.js`, `audit.test.js`; final/backend.json |
| Current role/status overrides stale JWT claims; cross-workspace access is denied | Passed | `rbac.test.js`, `ownership.test.js`, `conversations.test.js`; final/backend.json |
| Last-active-Admin guards and Admin-only user/connection/invitation operations hold | Passed | `rbac.test.js`, `connections.test.js`, `invitations.test.js` |
| Viewer cannot ask or open private history; pinned, accessible workspace insights permit reruns | Passed | `execution.test.js`, `conversations.test.js`, `insights.test.js`; browser-final/playwright.json |
| Destructive/multiple SQL is rejected; bypassed validator writes fail at PostgreSQL | Passed | `ai-pipeline/tests/test_validator.py`; backend `execution.test.js` |
| Raw client SQL is ignored; initial QUESTION audit failure prevents inference/execution | Passed | `execution.test.js`, `audit.test.js` |
| SQL must match stored approval; reruns use stored SQL; timeout/caps/errors are controlled | Passed | `execution.test.js` |
| Ownership, duplicate replay/conflict, one pending turn and history restoration are enforced | Passed | `conversations.test.js`; browser final Analyst scenario |
| Snapshot row/byte limits hold; oversized envelope returns 503/history_saved:false and never repeats execution on replay | Passed, including new regression | `conversations.test.js`; phase4/history.json and final/backend.json |
| Schema refresh distinguishes structural change from unchanged data; deleted connections are unusable | Passed | `connections.test.js`, `execution.test.js`, `conversations.test.js` |
| Saved Insight permissions and ownership are enforced | Passed | `insights.test.js`, `ownership.test.js`; browser Viewer/foreign-workspace scenarios |
| Invitation acceptance, expiry, revocation, resend and SMTP failure are controlled | Passed | `invitations.test.js`, `invitation-email.test.js`; browser invitation scenario |
| Audits exclude secrets/result rows; trace linkage is retained | Passed | `audit.test.js`, `audit-api.test.js`; wire-final/wire-smoke.json |
| Retry limits and default-off fallback hold without a real provider | Passed | `ai-pipeline/tests/test_pipeline.py`, `test_nl2sql_service.py` |
| Role controls, loading/empty/error states, readiness and pending polling behave correctly | Passed | frontend `permissions.test.js`, `pages.*.test.jsx`, `components.test.jsx` |
| Pagination, full-result CSV export and chart overrides behave correctly | Passed | frontend `components.test.jsx`, `csv.test.js`, `recommendChart.test.js`; browser Analyst scenario |
| Admin connects and opens schema; Analyst gets correct SQL result/chart/data | Passed | browser-final scenarios 1–2; three representative success screenshots attached across the suite |
| CLARIFY/BLOCKED cause no business execution | Passed: no execution events, no returned results and **zero logged business-role statements** | browser-final safety scenario attachment; PostgreSQL log |
| Reopening history adds no inference call or SQL execution | Passed | browser-final Analyst scenario; unchanged controlled-AI run count and execution-event count |

## 5.5.4 Automated Test Execution and Results

| Final local suite | Passed | Failed | Skipped | Evidence |
| --- | ---: | ---: | ---: | --- |
| Backend unit/API | 436 | 0 | 0 | final/backend.json, backend.log |
| AI pipeline | 360 | 0 | 0 | final/ai-pipeline.xml, ai-pipeline.log |
| Training/evaluation utilities | 68 | 0 | 0 | final/ai-training.xml, ai-training.log |
| Frontend unit/component | 154 | 0 | 0 | final/frontend.json, frontend.log |
| **Unit/API/component total** | **1,018** | **0** | **0** | final/verification.json |
| Browser integration with controlled AI | 6 scenarios | 0 | 0 | browser-final/playwright.json and html/index.html |
| HTTP smoke, actual FastAPI, model unloaded | 1 check / 7 assertions | 0 | 0 | wire-final/wire-smoke.json |
| Frontend production build | Passed | — | — | final/frontend-build.log |
| Actual-model HTTP smoke | **NOT RUN** | — | — | model/real-model.json |
| Hosted CI | **NOT RUN** | — | — | Workflow edited and YAML parsed locally only |

The final gate ran 18:46:00–18:49:21 UTC. Test discovery was checked from machine reports and the per-case catalogue. Final browser execution had zero retries/flaky results. Non-failing LangGraph deprecation and Node color-environment warnings remain in raw logs.

Initial failures and corrections:

| Classification | Initial observation | Correction and verification |
| --- | --- | --- |
| Test defect | Training stalled after 33 completed tests; stack dump blocked in schema extraction using the old default DSN, despite EVAL_PG_DSN | Use the configured DSN for reachability/schema extraction; bound schema connection time to 10 seconds. Focused 68/68 and final 68/68 passed. Initial process was terminated, not counted as successful. |
| Environment/setup | Frontend baseline 153 passed / 1 lazy-route timeout during concurrent cold imports | Limit jsdom workers to two. No assertion or timeout relaxation. Focused routing 16/16 and final frontend 154/154 passed. |
| Browser test defects | Initial browser execution 1 passed / 5 failed: exact Ask locator omitted its arrow; invitation reuse expected 410 but the implementation returns 400 | Correct the accessible locator and existing error-contract assertion. Corrected and final runs both passed all six scenarios. Original screenshots/traces retained. |
| Controlled service fixture | Inspection found approved SQL differed between response and stored VALIDATED stage | Align the known safe SQL in the controlled fixture; approved result is also checked against a separate real database count. |

No application authorization or SQL-safety defect was reproduced. The history storage-limit response already behaved as implemented. The schema-extraction utility received the small connection-timeout robustness fix; application permissions/features were not expanded.

Actual-model blocker: cached Qwen and checkpoint-875 files exist, but the prerequisite check observed **1,136,828,416 bytes available RAM** on a machine with about 7.65 GiB total. It did not load weights because the check requires 8 GiB available. No actual response status, semantic score or timing is claimed. Evaluation-utility gold/mock scores are not model metrics.

Cleanup passed: only this run's cluster was stopped; its database files remain as stopped evidence. All four allocated ports were verified closed in `cleanup-verification.json`. The temporary legacy database's create/drop events are in `final/resource-events.jsonl`. Existing application databases and `.env` files were not modified.

Evidence limitation: the first execution of the existing wire script refreshed its legacy `artifacts/wire-smoke.json` before output redirection was added. That previous summary was overwritten; its old contents were not recoverable from this run. The fresh result is retained, and subsequent wire evidence uses unused phase directories. Previous timestamped run directories were not overwritten.

## 5.5.5 Requirement Traceability for Automated Testing

Authority: original SDD **Chapter 2**, supplied as `SDD_DataSphere AI (1).pdf`, with existing text extraction `documentation-review/sdd.txt`. Source hashes and original excerpts are retained in `requirements-source.json`. Some historical Chapter 5 labels conflict with Chapter 2; the original meanings below take precedence. No FR IDs were invented for newer features.

| Requirement wording / scope | Test mapping | Observed verification scope |
| --- | --- | --- |
| FR1.1: “The system shall allow users to create an account by entering their Full Name, Work Email, and a Password.” | backend auth; browser registration fixtures | Implemented registration, workspace/Admin and password storage behavior passed |
| FR1.4: password/Work Email identity verification; business rule specifies five failed attempts trigger temporary lockout | auth, audit; browser real login | Authentication/lockout passed; full proposed dashboard scope is not claimed |
| FR1.5: Remember me to prolong an active session | No matching implemented behavior | Not verified; ordinary JWT expiry is not this requirement |
| **FR1.6**: account recovery using a Forgot password link; reset links expire after 30 minutes | No matching implemented flow | **Password recovery is not verified; never mapped to RBAC** |
| FR2.3: check credentials and establish a secure, read-only test connection | connections, execution; browser Admin scenario | Implemented PostgreSQL subset passed |
| FR2.4: tenant-workspace saved active connections and indicators | ownership, connections; browser workspace isolation | Workspace access/isolation passed |
| FR2.5: OpenSchema navigation from connection cards | frontend connection/schema; browser Admin scenario | Implemented schema navigation passed |
| FR6.3: structured, paginated retrieved SQL dataset | frontend ResultsGrid/components; browser data result | Pagination/data rendering passed |
| **FR6.5**: “The system shall provide a download icon to allow the user to export the raw retrieved dataset locally.” | csv/components; browser actual CSV download | Raw retrieved-result CSV export passed; not FR6.6 |
| **FR10.2**: “The system shall enforce user roles to ensure that dashboards, data models, and system settings are accessible only to authorized users.” | rbac, ownership, conversations, invitations; role-specific browser scenarios | Implemented workspace/API RBAC passed; unimplemented dashboard features not implied |
| History, readiness, invitations and Saved Insight sharing extensions | Existing named API/frontend cases and browser scenarios | Behavior mapped; no agreed original Chapter 2 FR ID assigned |

For SQL safety, audit redaction and remaining workflow assertions, use the behavior-to-test matrix and per-case catalogue above rather than assuming every original SDD screen or nonfunctional requirement is complete.
