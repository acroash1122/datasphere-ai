# Hybrid intent implementation report

Implemented locally on 22 October 2026 (Asia/Karachi). No push, deployment, production-data
change, destructive application migration, frontend redesign or user-service restart.

1. **Verified original weaknesses.** `link_schema` uses name/fuzzy matching and synonyms;
   its confidence is weighted word coverage. It extracts operations/categories and can
   clarify low coverage or ambiguous cross-table columns. It does not fully encode DISTINCT
   entity counts, HAVING, absence, predicate scope or relative dates. `plan_query` adds FK
   bridges but prunes before generation; a missed entity can therefore remain invisible to
   the generator. Existing SQL safety checks do not establish business-result correctness.

2. **Implemented flow.** Rules first; conservative semantic-completeness router with reason
   codes; same local Qwen for typed interpretation when needed; authorized metadata expansion
   and reinterpretation; deterministic structure/reference/type/source/relationship checks;
   interpretation passed into generation and correction; normal safety validation followed by
   targeted AST checks. Simple supported questions have no extra model call. Complex failures
   cannot silently fall back to incomplete rules or the external SQL adapter.

3. **Principal files.**

   | File | Purpose |
   |---|---|
   | `ai-pipeline/schema_linker.py` | Explicit coverage labeling; preserve existing linker fields |
   | `ai-pipeline/semantic_router.py` | Maintainable routing patterns and reason codes |
   | `ai-pipeline/semantic_intent.py` | Strict typed non-executable representation and grounding |
   | `ai-pipeline/hybrid_intent.py` | Local Qwen call, trusted clock/glossary, safe metadata selection, expansion and budgets |
   | `ai-pipeline/local_inference.py` | Shared generation lock |
   | `ai-pipeline/semantic_sql.py` | Critical requirement checks using sqlglot |
   | `ai-pipeline/graph.py` | Route, plan, generate, validate and correct with interpretation |
   | `ai-pipeline/nl2sql_service.py` | Guidance in both prompt styles; preserve baseline prompt format |
   | `ai-pipeline/main.py` | Bounded optional internal context and compatible diagnostics/error fields |
   | `backend/src/services/conversation.service.js` | Recheck owner/workspace/connection; retrieve only three prior completed questions |
   | `backend/src/services/aiPipeline.service.js` | Optional server-owned context forwarding |
   | `backend/src/controllers/ask.controller.js` | Context integration and explicit safe model-failure messages |
   | `backend/src/services/conversationResponse.js` | Preserve optional error classification in saved history |
   | New hybrid tests and fixtures | Routing, validation, failure, privacy, SQL guards and controlled comparison |
   | `docs/HYBRID_INTENT.md`, `.env.example`, AI README | Configuration, budgets, methodology and limits |

   The initial repository was already extensively modified. The first status output was
   recorded and the `starting-status.txt` snapshot excludes the first newly created hybrid
   files. Existing user changes were preserved. Git ownership was handled with per-command
   `-c safe.directory=...`; no global Git configuration was changed.

4. **Enable/disable.** Default `HYBRID_INTENT=on`; set `HYBRID_INTENT=off` in the AI service
   environment to restore the baseline. `INTENT_TIMEOUT_SECONDS=60` is the total interpretation
   budget, with two calls maximum. `APP_TIMEZONE=UTC` and `INTENT_BUSINESS_DEFINITIONS={}` are
   server-controlled defaults. Restart the existing AI service and backend to load changes.
   See `docs/HYBRID_INTENT.md` for all limits and Windows IANA-timezone prerequisites.

5. **Commands actually executed.** Paths below are relative to the repository unless noted.

   ```powershell
   git -c safe.directory='C:/University/FYP/Project(DataSphere)/datasphere-ai' status --short
   # From ai-pipeline/ (several focused/final iterations):
   .\venv\Scripts\python.exe -m pytest tests -q
   .\venv\Scripts\python.exe -m pytest tests/test_hybrid_intent.py -q
   .\venv\Scripts\python.exe -m pytest tests/test_hybrid_intent.py tests/test_hybrid_comparison.py -q
   $env:HYBRID_COMPARISON_REPORT = (Join-Path (Resolve-Path '..').Path 'reports\hybrid-intent-20261022\comparison.json')
   .\venv\Scripts\python.exe -m pytest tests -q --junitxml=../reports/hybrid-intent-20261022/ai-tests-final.xml
   # From backend/:
   node node_modules/jest/bin/jest.js --config jest.hybrid.config.cjs --runInBand
   # From repository root:
   node scripts/test-run.cjs setup
   node reports/hybrid-intent-20261022/run-backend.cjs 'artifacts/automated/20261021T201935372Z-6ca9ef'
   node reports/hybrid-intent-20261022/run-backend.cjs 'artifacts/automated/20261021T201935372Z-6ca9ef' backend-final
   node reports/hybrid-intent-20261022/run-backend.cjs 'artifacts/automated/20261021T201935372Z-6ca9ef' backend-verified
   node scripts/test-run.cjs cleanup 'artifacts/automated/20261021T201935372Z-6ca9ef'
   node reports/hybrid-intent-20261022/model-preflight.cjs
   git -c safe.directory='C:/University/FYP/Project(DataSphere)/datasphere-ai' diff --check -- ai-pipeline backend/src
   ```

   Node syntax checks also ran on the changed backend modules and tests. A sandboxed Python
   compile command could not start the Windows Store interpreter; pytest ran successfully
   through reviewed execution outside the sandbox. No dependencies were installed. Earlier
   test iterations exposed an empty-context compatibility issue (fixed in implementation)
   and an incorrect APPROVED assertion in a new backend test (corrected to the existing
   EXECUTED API contract). Original behavioral assertions were retained. Initial failing
   evidence is kept alongside final results.

6. **Verification evidence.**

   - Existing AI baseline: **378 passed**, with the feature explicitly off.
   - Final AI deterministic/mocked suite: **452 passed**, including the 378 baseline cases
     and 74 new hybrid cases. See `ai-tests-final.xml`; this covers the router, interpretation
     validation, correction, schema expansion, context, failure/safety and comparison.
   - Backend unit checks without a database: **5 passed**.
   - Full backend suite: **476 passed / 18 suites**, recorded in `backend-verified.json` and
     `backend-verified.log`. Authentication, authorization, auditing, connection ownership,
     read-only execution and conversation boundaries run against a new private PostgreSQL
     cluster with synthetic data. Only that verified cluster was stopped; retained evidence
     lives in `artifacts/automated/20261021T201935372Z-6ca9ef`.
   - **Real-Qwen hybrid evaluation: NOT RUN.** Earlier health showed a loaded CPU model;
     the final resource probe measured **0.96 GiB free / 7.65 GiB total**, insufficient to
     load a second approximately 3 GiB model process. The final 3-second health probe also
     could not reach the existing service. No existing service was restarted. Exact probe
     details are in `real-model-status.json`.
   - No frontend build/browser suite was required for this backend/AI change.

7. **Controlled baseline-versus-hybrid comparison.** `comparison.json` records eight
   scenarios. The interpreter is a fixture, and **both modes receive the same SQL queue**.
   A rejected candidate allows the next queued correction. This measures the guards and
   workflow, not model quality. Fixture SQL executes only in in-memory SQLite; its monthly
   DATE_TRUNC function is emulated, not a PostgreSQL-equivalence claim.

   | Scenario | Baseline observation | Hybrid observation |
   |---|---|---|
   | Simple comparison | Correct schema and fixture result | Same result; zero interpretation calls |
   | Distinct count + department + HAVING | Incomplete queued SQL approved; wrong fixture result | Rejected, corrected, all checked conditions and expected result preserved |
   | Never enrolled | Extra course context; missing absence condition approved | Minimal relevant schema; correlated absence required; expected result |
   | Undefined struggling metric | Clarification | Business clarification; no SQL generation |
   | Monthly orders this year | Missing year bounds approved; wrong fixture result | Bounds required; corrected candidate produces expected result |
   | Missing initial table | Incomplete selected schema; full-schema validator still accepts supplied SQL | One expansion and reinterpretation; complete schema and expected result |
   | Ambiguous name | Clarification | Clarification without a model call |
   | Explicit write | Blocked | Blocked before model calls |

   Schema selection, condition preservation, fixture results, terminal behavior, model-call
   counts, expansion count and mocked wall time remain separate fields. No production
   latency or improved Qwen accuracy is claimed.

8. **Remaining limits.** Heuristic routing is not comprehensive natural-language parsing.
   The SQL-trained adapter's structured JSON reliability needs real-model evaluation.
   AST guards prefer canonical forms and may reject equivalent complex SQL. Their source
   anchors and structural checks do not prove full semantic equivalence, business definitions,
   join cardinality or composite-key correctness. Time ranges have date precision. Expansion
   cannot retrieve uncached/unauthorized objects, and only prior questions are supplied as
   conversation context. These limits and supported canonical forms are documented in
   `docs/HYBRID_INTENT.md`.

9. **Safety retained.** No authentication/authorization middleware or SQL execution gate was
   removed. Only safety-approved SQL that also passes applicable semantic guards can reach
   the existing audit-controlled, read-only executor. Malformed interpretations, unknown
   objects, ambiguous meaning and unavailable models never authorize complex-query execution.

Follow-up: the user's live simple-query failure and its repair are documented in
`SIMPLE_QUERY_FIX.md`. After that fix, the complete AI suite passes **473 tests**; the
earlier 452-test result above records the original implementation checkpoint.

The first-query timeout investigation is documented in `INFERENCE_TIMEOUT.md`: one live
synthetic inference probe timed out, and subsequent cancellation, deadline, busy-response
and compact-prompt changes pass **486 AI tests and 7 focused backend tests**. Live speed
after these changes has not yet been measured.
