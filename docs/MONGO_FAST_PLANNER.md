# MongoDB fast planning: implementation and verification

**Follow-up:** A copied question with outer curly quotes exposed an input-normalization gap. That gap is fixed, and separate Python model timings have now been added. See [trace diagnosis and timing verification](MONGO_TRACE_TIMING.md). The baseline figures below describe the original verification run.

Verified on 10 December 2026. Starting branch: `feat/slack-insight-sharing`; HEAD:
`375ab1853324a6506cdfa4403b2356f2176f3a07`. Earlier local authentication,
configuration, README, and rotating-chat-message edits were preserved. No dependency
versions, PostgreSQL planning/execution, model weights, or frontend flow were changed.

## Changes

- `backend/src/services/mongoRulesPlanner.js`: pure rules and existing direct-shortcut matching; no I/O or model imports. Structured decisions are `planned`, `clarify`, or `unmatched`. Shared month-boundary and field-resolution helpers preserve the existing date-filtered counts and sales ranking. New monthly counts use the existing `time_bucket: month` convention and ascending UTC month keys.
- `backend/src/controllers/ask.controller.js`: routes complete supported questions through rules; ambiguous performance ranking asks for a metric; unmatched wording calls Qwen once. Both structured rules and Qwen use the unchanged shared compiler. Legacy counts and special sales-by-region retain their execution/audit formats and also validate their identifiers/types with that compiler. Special sales-by-region continues to include completed AND shipped orders; ranked completed sales includes completed only.
- `backend/src/services/mongoTiming.js`: one structured timing summary per initial Mongo question reaching planning, including clarification and failed attempts. Existing saved-query reruns do not replan or emit this planning summary.
- `backend/src/services/mongoPlannerFailure.js`: allowlisted failure mapping. Upstream HTTP 504 or Axios timeout becomes a safe timeout message (HTTP 504). The exact Python model-busy response becomes a busy message (503). Authentication/configuration HTTP statuses are logged safely and receive a general unavailable message (503). There are no retries or timeout increases. A successful upstream response with no plan still returns `CLARIFY` (200).
- `backend/tests/mongo-rules.unit.test.js`, `backend/tests/mongo-planning.test.js`, and `backend/jest.mongo-unit.config.cjs`: parser/compiler, routing/model-bypass, failure/timing, direct-shortcut, and stored-plan replay coverage.

Rules match the whole request. Additional filters, negations, or ranges outside the
small grammar remain unmatched and receive one Qwen attempt; rules never execute a
partial interpretation. A monthly rule requires exactly one date field in the
collection. Multiple date fields produce a clarification question instead of a guess.
Fields and types must still pass the compiler. The configured MongoDB credentials
and read-only execution account are reused unchanged.

## Actual timeout behavior

`mongo_planner.py` calls `generation_slot()` directly. With no parent inference
control, `local_inference.py` constructs its control from `SQL_TIMEOUT_SECONDS`
(default 60 seconds, clamped to 1-120). The local AI `.env` is configured to 60.
This also governs Mongo planning despite the variable's SQL-oriented name.
The SQL graph's `PIPELINE_TIMEOUT_SECONDS` is not the Mongo endpoint deadline.

The stopping check is cooperative: model loading, prompt processing/prefill, CPU
scheduling, and an individual model step can exceed the budget before a check can
stop it. A 60-second setting does not guarantee an HTTP response within 60 seconds.
Node's `/mongo/plan` Axios timeout is 180000 ms here (`AI_TIMEOUT_MS`); the browser
Ask timeout is 220000 ms. Mongo connection selection/connect timeouts are 8000 ms
and query `maxTimeMS` is 5000 ms. None were increased.

## Live observations

A baseline with timing instrumentation was captured BEFORE routing changes, using
the existing local MongoDB connection and its 24-order seed. The same connection,
questions, host, seed, and running CPU AI service were used after the changes.
Weights were already loaded. Requests ran sequentially through Express HTTP using
Supertest in a local process, including authentication, audit persistence, and actual
MongoDB execution. These are HTTP request latencies, not browser rendering times.

This is ONE sample per question per version, with other development/verification
processes on the laptop not controlled. It demonstrates routing and correctness;
it is not a repeatable speedup ratio or a throughput benchmark. The baseline's
initial count also includes initial connection/setup costs.

| Question | Before: HTTP elapsed / outcome | After: HTTP elapsed / outcome | Qwen requests before -> after |
|---|---|---|---|
| How many orders are there? | 954 ms / 24 | 574 ms / 24 | 0 -> 0 |
| Show the number of orders per month. | 134943 ms / planner failure; upstream 504 | 98 ms / Jan-Jun 2026, 4 each | 1 -> 0 |
| Show completed orders per month. | 162344 ms / planner failure; upstream 504 | 34 ms / Jan-Jun 2026, 1 each | 1 -> 0 |
| Show the top 2 regions by total sales from completed orders in January 2026. | 1155 ms / North, 1200 | 48 ms / North, 1200 | 0 -> 0 |
| Which region performed best? | 180673 ms / planner failure; no upstream HTTP status captured | 13 ms / asks for order count or total sales | 1 -> 0 |

The baseline had two confirmed upstream HTTP timeouts. Its last failure occurred
near the backend's 180-second wait limit, but baseline instrumentation did not
capture a transport error code, so its precise cause is not asserted. There were
no planner calls or timeouts for the five acceptance prompts after the change.
Qwen request counts count calls to the planner service, not measured invocations
of Python `model.generate`.

| Question | Before planning / compile / execution (ms) | After planning / compile / execution (ms) |
|---|---|---|
| Count | 0.55 / absent / 559.84 | 0.53 / 0.36 / 375.80 |
| Monthly count | 134692.17 / absent / absent | 1.29 / 0.15 / 71.10 |
| Completed monthly count | 161475.27 / absent / absent | 0.57 / 0.15 / 17.51 |
| January ranking | 8.12 / 17.54 / 652.66 | 0.27 / 0.13 / 28.80 |
| Ambiguous ranking | 180333.01 / absent / absent | 0.08 / absent / absent |

Baseline upstream HTTP durations were 134687.29, 161467.93, and 180328.86 ms for
the monthly, completed-monthly, and ambiguous requests respectively. These are
backend-observed HTTP durations, NOT Python model-generation measurements.
No model-generation timing is claimed. The evidence does not separate prompt
processing from token generation, so it does not establish which model/prompt
change would improve the remaining unmatched-question path.

Raw local evidence is retained under `artifacts/mongo-fast-planner/`:
`baseline.json`, `after.json`, `baseline-ask.controller.js` (instrumented original
routing), `benchmark.cjs`, `backend-command.json`, `backend-tests.json`, and logs.
This folder is ignored by Git. Baseline/after runs added question/execution audit
records in the existing workspace; they only read the MongoDB business data.

## Automated verification

The existing `scripts/test-run.cjs setup` created a separate PostgreSQL cluster:
`artifacts/automated/20261210T091215196Z-ff18ce/`. All reset/migration/fixture hooks
ran against that cluster's marked `datasphere_test_system` database, never the
working application database. On Windows, sandboxed initdb failed to create its
restricted token; setup succeeded outside the sandbox. The test cluster is stopped
with the runner's ownership-checked cleanup and its files/evidence retained.

Commands actually run from the repository root:

```powershell
node scripts/test-run.cjs setup
node backend/node_modules/jest/bin/jest.js --config backend/jest.mongo-unit.config.cjs --runInBand
node artifacts/mongo-fast-planner/run-tests.cjs
```

The last command verifies ownership with the repository runner and uses its
`environment()` settings. It invokes, from `backend/`:

```powershell
node node_modules/jest/bin/jest.js --runInBand --runTestsByPath tests/mongo-rules.unit.test.js tests/mongo-planning.test.js tests/insights.test.js tests/execution.test.js tests/propagation.test.js tests/conversations.test.js tests/dashboards.test.js --json --outputFile=<absolute artifacts/mongo-fast-planner/backend-tests.json>
```

Result: **7 suites, 141 tests passed** (including 18 parser/compiler and 17 Mongo
routing/integration cases). MongoDB and Qwen are doubles in these automated tests;
PostgreSQL persistence, authentication, audits, pinning, and replay are real.
They verify exact compiled filters/bounds/order/limit, no partial execution, no
Qwen on rules or ambiguity, one Qwen attempt on unmatched input, compiler rejection,
safe error messages, one timing summary, and saved monthly-plan replay without
replanning. Existing SQL execution, error propagation, conversations, insights,
and dashboard regressions also pass.

From `ai-pipeline/`:

```powershell
.\venv\Scripts\python.exe -m pytest tests/test_inference_limits.py -q
```

Result: **13 passed**. No Python code or prompt changes were required.
The pure parser/compiler suite also passed independently: **18 passed**.
Live MongoDB correctness was separately checked as reported above. No browser
benchmark, full-project gate, retraining, deployment, or push was performed.

## Reading the trace timings

Look for `event: mongo_request_timing` / message `MongoDB request timing` in the
existing Winston backend log or terminal. Match `trace_id` to the question's trace.

- `planner_path`: `direct_rule`, `structured_rule`, or `qwen`.
- `durations_ms.planning_ms`: interpretation, including a Qwen HTTP wait if used.
- `upstream_request_ms`: only the backend's `/mongo/plan` HTTP duration. It is a
  SUBSET of planning time; do not add it again. Absent when Qwen was bypassed.
- `validation_compile_ms`: shared schema validation/compilation; absent if no plan
  reached that stage.
- `execution_ms`: credential setup, Mongo connection/query, and result conversion,
  excluding the subsequent audit write; absent if no query was attempted.
- `total_ms`: controller entry through response/history preparation. Also includes
  schema/audit/connection lookups, so it need not equal the listed stage durations.
  HTTP middleware/authentication are outside this total.
- `outcome`: executed, clarify, planner_failed, compilation_rejected,
  connection_changed, execution_failed, or error.
- `failure_category` and optional `upstream_http_status`: allowlisted diagnostic
  signals. An upstream authentication/configuration failure is distinguished here,
  without sending that detail to the browser.

Timers use `performance.now()` and record only stages that ran. Summaries contain
no credentials, questions, model output, connection bodies, or raw Axios errors.

To inspect the current log in PowerShell from the repository root:

```powershell
Get-Content backend/logs/datasphere-*.log -Tail 100 | Select-String 'mongo_request_timing'
```

## Windows live verification checklist

1. Keep MongoDB and PostgreSQL running. Start the AI service as usual if you also
   want to test unmatched wording; fast rules do not call it, although the current
   frontend still checks model readiness before enabling Ask.
2. In the existing backend nodemon terminal enter `rs`; otherwise start
   `npm.cmd run dev` from `backend/`. Run only one backend on port 5000.
3. Open the frontend and select the existing Mongo Demo connection. Refresh its
   cached schema if the date/status fields were added after connecting. Its
   `orders.order_date` field must contain BSON dates, not strings. The examples
   below use the user's 24-order January-June 2026 seed; no seed was replaced.
4. Ask `How many orders are there?` Expect **24** and path `direct_rule`.
5. Ask `Show the number of orders per month.` Expect January through June 2026,
   chronologically, with **4** orders each; path `structured_rule`, no upstream time.
6. Ask `Show completed orders per month.` Expect **1** per month for the same six
   months, path `structured_rule`, no upstream time.
7. Ask `Show the top 2 regions by total sales from completed orders in January 2026.`
   Expect **North, 1200** only. A limit of two is a maximum, not a requirement to
   return two regions. Date bounds are January 1 inclusive and February 1 exclusive.
8. Ask `Which region performed best?` Expect a question asking whether to use order
   count or total sales. There must be no execution or upstream timing.
9. Try `Show completed orders per month excluding North.` The narrow rule must not
   drop that exclusion. It gets one Qwen attempt; an unavailable or unrecognized
   plan produces an error/clarification without Mongo execution. A valid Qwen plan
   still passes the shared compiler. This path may remain slow on the CPU model.
10. Pin a monthly chart and rerun it from Saved Insights. It should replay the saved
    plan without asking Qwen again. Refreshing to a schema missing the date field
    must block replay and suggest refreshing the schema.
