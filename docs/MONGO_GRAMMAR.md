# MongoDB compositional planner: implementation and verification

Implemented on `feat/slack-insight-sharing`, starting at `375ab1853324a6506cdfa4403b2356f2176f3a07`, with the existing dirty working tree preserved. This increment changes the MongoDB interpretation and routing path, its tests, and evaluation tooling. It does not change SQL planning, the plan compiler, read-only database executor, saved-insight replay, timeout settings, dependencies, or the model.

## Failure modes and routing

| Interpretation | Action | Timing outcome |
| --- | --- | --- |
| Complete supported clauses with unambiguous schema resolution | Compile the existing plan and execute | `executed` |
| Missing metric/collection/date field, incompatible types, conflicting conditions | Focused clarification, no model or query | `clarify` |
| Recognized unsupported operation, exclusions/negation/OR, multiple grouping fields | Explain the current limitation, no model or query | `unsupported` |
| Residual wording that may describe a supported question | One Qwen request with the confidently selected collection | Existing Qwen outcomes |
| Qwen drops or changes an extracted condition, metric, grouping, date, or ranking | Reject before compilation/execution | `constraint_rejected` |
| Qwen timeout, busy service, connection failure, invalid plan | Existing safe error/clarification with distinct failure category | Existing planner/compiler outcomes |

Public responses retain the existing API: explanations and clarification requests both use HTTP 200 / `status: CLARIFY`. Timing distinguishes their reasons. Existing trace IDs, safe logging, audit records, compilation, and connection-change checks remain in use. A rejected model interpretation is audited as `CLARIFY` and never produces an `EXECUTED` event.

## Bounded grammar

`backend/src/services/mongoGrammar.js` takes only a question and cached schema. It tokenizes and independently recognizes collection references, an operation/measure, filters, grouping, dates, and ordering, then assembles the existing plan shape. There is no database, model, HTTP, environment, or credentials access in that module.

Supported wording includes:

- `count`, `number of`, `how many`; `sum [of] <numeric field>` or `total <numeric field>`.
- An exact collection name or its unambiguous singular form. A collection can also be inferred when the referenced fields identify just one cached collection.
- Exact field names, qualified names, underscore-to-space display forms, and unambiguous plural grouping forms. Exact names win over aliases. Only `orders.total` has the explicit domain aliases `order value`, `sales`, and `revenue`.
- Known status adjectives immediately before a named collection, using its text `status` field, or `state` when `status` is absent. Arbitrary status values can use explicit equality: `state equals "awaiting review"`.
- Typed field comparisons: `equals`, `is`, `>`, `>=`, `<`, `<=`, `greater than`, `at least`, `less than or equal to`, `above`, `below`, `exceeds`, and related bounded phrases in `COMPARISONS`. Strings with multiple words must be quoted. Numbers, booleans, and ISO calendar dates are type checked against the cache.
- `grouped by`, `group by`, `by`, `per`, or `in each <field>` before or after filters. Monthly grouping uses the sole date field; multiple date fields require clarification.
- `in <month> <year>`, `in <year>`, `<date field> in <month> <year>`, explicit ISO field comparisons, and unqualified `after`/`before`/`since`/`on or after`/`on or before` ISO boundaries when one date field exists. Named periods use inclusive UTC start and exclusive next-period start.
- `top/bottom <1..100> <group> by <metric>`, aggregate-value ascending/descending ordering, or highest/lowest first. Conflicting directions are clarified. Monthly labels remain chronological unless aggregate-value sorting is requested.

Examples that compose these clauses:

```text
Count pending orders with total greater than 3000, grouped by region.
Count pending orders grouped by region with total greater than 3000.
Show the number of pending orders per region where total is above 3000.
Count pending orders by region with total greater than 3000 in January 2026.
Count pending orders per month with total greater than 3000.
Show the bottom 2 regions by sum of total from completed orders in January 2026.
Sum cost from paid invoices by category where cost >= 200.
```

Every accepted token must belong to a clause or a small set of connective words. Recognized exclusions, extra date ranges, contradictory equality/range filters, sort conflicts, incomplete comparisons, wrong types, and unsupported grouping/sort requests cannot disappear into a deterministic answer. The current compiler still allows at most five comparisons, a single grouping field, count/sum, optional month buckets, and aggregate-value ranking. Median, average, distinct, joins, exclusions/negation, OR, null comparisons, arbitrary sort fields, and descending date-label sorting are outside this increment.

The compatibility facade preserves the legacy direct count and `Total sales by region` shortcuts. The latter still sums completed **and shipped** orders; adding an explicit status/month uses the compositional plan instead. Both shortcut validation and structured rules use the existing compiler, while the shortcuts retain their existing read-only executors and audit representation.

## Qwen fallback and semantic guard

Residual wording such as `Could you count pending orders ...` or `Rank two regions using the value of shipped orders` still falls back once. Unknown synonyms and clause arrangements outside this bounded grammar can also fall back. No second model call, retry, longer timeout, or model change was added.

Confident partial interpretation is retained even when the whole question is not understood. Before compiling a Qwen plan, `reviewMongoPlan` compares the known collection, operation, measure, grouping, bucket, sort, limit, and every extracted typed comparison, including strictness and date bounds. It also rejects contradictory returned filters. Schema context can use the resolved collection even when the question mentions a singular alias.

This guard is a practical constraint check, not a proof of arbitrary natural-language meaning. It cannot validate a qualifier that neither the grammar nor a separately known constraint extractor understands, or guarantee model accuracy on unrecognized wording. Compiler acceptance alone is never reported as semantic correctness. Model fallback remains a bounded limitation requiring further evaluation.

## Evaluation design and results

`scripts/evaluate-mongo-grammar.cjs` runs the frozen pre-change rules and the new rules on the **same 41 inputs**. It starts its own authenticated loopback MongoDB, seeds synthetic fixtures, executes through the production compiler and read-only executor using a `read` role, and stops only that child server. Expected plans and row calculations are separate fixture/oracle code. It does not reset existing databases.

The development fixture has 30 cases. Before writing the grammar, 11 cases and a second schema were generated and reserved without reading them during implementation. The reserved schema uses `invoices.cost/category/issued_at`, rather than `orders.total/region/order_date`. The first held-out evaluation passed 11/11, before later general safety hardening. The holdout was generated by the same implementer, so it is weaker evidence than an independently authored external benchmark.

Reservation SHA-256: `c3207e7159a0b5170fb4f3da1b5dc72fe482adf60a6b22de541ab9299017849b`. Freeze and first-pass evidence are in `artifacts/mongo-grammar/holdout-freeze.json` and `holdout-first-pass.json`.

| Measure over 41 cases | Before | After |
| --- | ---: | ---: |
| Correct answers with exact plans and real MongoDB rows | 6 | 27 |
| Correct clarifications | 1 | 6 |
| Correct unsupported explanations | 0 | 6 |
| Incorrect executions observed | 0 | 0 |
| Decisions without Qwen, including clarification/unsupported | 7 (17.1%) | 39 (95.1%) |
| Qwen fallback route calls in controlled harness | 34 | 2 |
| Actual model generations in this harness | 0 | 0 |
| Actual model timeouts in this harness | Unverified | Unverified |

All 27 answer cases passed exact plan and expected-row assertions. All 12 expected clarification/unsupported cases were handled correctly; the remaining two cases correctly selected fallback. The baseline's unhandled fallback questions have **unknown model correctness**, not presumed wrong answers. Zero incorrect executions applies only to executions actually performed.

The Qwen hook is controlled to return no plan in this route comparison. The 34-to-2 change measures fallback demand, not successful real Qwen answers or generation latency. Separate API tests use mocked correct, incorrect, busy, timeout, and invalid model responses and assert whether Qwen, compiler, executor, and audit were called.

Measured local stage times from `artifacts/mongo-grammar/eval-verified/results.json` (single sequential run, milliseconds):

| Stage | Before median (sample count) | After median (sample count) |
| --- | ---: | ---: |
| Rules interpretation, all inputs | 0.011 (41) | 0.450 (41) |
| Compilation, structured answers | 0.317 (4) | 0.045 (25) |
| Database execution, actual answers | 20.714 (6) | 18.020 (27) |
| Harness total, actual answers | 22.417 (6) | 19.218 (27) |
| Model wait/generation | Unverified | Unverified |

The new parser does more work locally to avoid expensive model routing. Execution/total medians have different answer populations and warm-up effects; they do not establish a database speed improvement. Model-free parser timing is not comparable to full model latency. The production trace instrumentation continues to record upstream duration and Python model-slot, load-wait, prompt preparation, generation, parse, and total stages when available.

Six real application API questions were also checked against independently calculated rows from the existing connected demo data. All six executed via `structured_rule` with no upstream/model stage. Planning took 0.25–3.43 ms, compilation 0.02–0.46 ms, database execution 13.32–186.44 ms, and recorded request totals 18.58–254.56 ms. The first external HTTP measurement was 716 ms and subsequent requests 28–54 ms; these include additional client/middleware overhead.

The original pending-orders trace `4b81f4c5-b050-4ce2-97b3-db2c3c11a922` previously spent 60,574.54 ms planning, including 59,947.85 ms generating, and timed out without database execution. Its new trace `7a234047-ee70-462e-b025-3445fc638adb` planned in 3.43 ms and returned `East: 2`, `North: 1`, matching the independent calculation. This is a historical-before/current-after observation, not a repeated controlled full-model benchmark. Live evidence: `artifacts/mongo-grammar/live-after.json`.

## Reproduction and regression checks

From the repository root:

```powershell
node backend/node_modules/jest/bin/jest.js --config backend/jest.mongo-unit.config.cjs --runInBand
node scripts/evaluate-mongo-grammar.cjs artifacts/mongo-grammar/evaluation-new-run
```

Use a fresh evidence directory for each evaluation. `DATASPHERE_MONGOD` can point to an installed `mongod`; the Windows default is `C:/Program Files/MongoDB/Server/9.0/bin/mongod.exe`. No additional package is required.

The broader regression run passed **259 tests across nine suites**, using a disposable PostgreSQL cluster created by the existing `scripts/test-run.cjs setup` ownership-checked runner. Its command/environment and results are recorded in `artifacts/mongo-grammar/grammar-command.json`, `grammar-tests.json`, and `grammar-tests.log`. It ran the rules, grammar, transport, Mongo API planning, insights, execution, propagation, conversations, and dashboards suites. The cluster was stopped after verification, with evidence retained. Saved Mongo insight replay compiles the stored plan without replanning; stale schema still blocks replay. SQL execution regressions passed.

Changes remain local; nothing was pushed or deployed.
