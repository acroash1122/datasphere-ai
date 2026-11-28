# Hybrid intent understanding

AI intent interpretation is **temporarily disabled by default at the user's request**.
The active configuration is `HYBRID_INTENT=off`: schema linking and intent use rules;
Qwen still generates SQL. Deterministic simple-aggregate guidance/repair, SQL validation,
read-only execution, time budgets and busy handling remain active. The optional model
implementation is retained and can be enabled later with `HYBRID_INTENT=on` and a service restart.

The rule linker still handles exact/fuzzy names, configured synonyms, simple aggregation,
grouping, top/bottom limits, types and keys. Its existing `confidence` field remains for
compatibility. `confidence_kind=schema_match_coverage` and `schema_match_coverage` explicitly
identify it as the legacy **weighted schema coverage score**, not a probability of correct
meaning. No learned/calibrated semantic confidence is reported.

## Flow

1. Keep the existing explicit-write guard before any inference.
2. Run `link_schema`. Unresolved cross-table name ambiguity still clarifies immediately.
3. `semantic_router.py` examines the original question and rule output. Negation, distinct
   entities, group conditions, multiple metrics, relative dates, boolean/filter conditions,
   unresolved concepts, heuristic business mappings, sorting and conversation references
   have explicit reason codes. High coverage does not bypass these checks.
4. Clearly supported simple requests require no extra interpretation call. Single-metric,
   single-dimension numeric aggregates also receive a validated interpretation built directly
   from the rule output, so their metric ownership/grouping/ranking guides SQL generation and
   receives semantic checks. Other simple shapes retain the existing path.
5. Complex requests call the **same configured local Qwen + adapter** with original question,
   rule output, metadata-only candidate schema, bounded authorized catalog, server glossary,
   trusted date/timezone and up to three prior questions. Descriptions and all user text are
   untrusted data. No new provider, embeddings service, private rows or record lookup is used.
6. Validate the structured response. The representation covers basic and derived metrics,
   metric-specific filters, distinct count entity/key, dimensions/grains, recursive boolean
   row and group filters, existence, sort, limit, date ranges and FK relationships. Every
   important component carries a phrase from the current question. Inherited string filter
   values must appear in the bounded conversation context when a follow-up is recognized.
7. If context is missing, search only the selected connection's authorized metadata, retain
   candidates and FK bridges, then reinterpret. An otherwise READY interpretation referencing
   a real object outside candidate context also expands/reinterprets before generation.
8. Pass the validated interpretation into **both** generator prompt styles and every correction.
   Legacy generic plan prose is replaced on this path because it cannot describe metric scope.
9. Run the existing full-schema SQL safety validator first. Then check critical requirements
   with sqlglot: output columns, aggregate targets/distinctness, filters/boolean scope,
   correlated absence, grouping, date boundaries, primary sorting, limit and FK equalities.
   Missing/changed requirements become FIXABLE and use the existing three-attempt correction
   loop. Every repaired query repeats safety and semantic checks before approval.

`simple_aggregate.py` additionally handles a narrow generator failure: the SQL places a
metric on an unrelated table and omits its real owner. A repair is allowed only for an
unfiltered flat simple aggregate, an exact uniquely owned metric, checked existing FK joins,
and a single unambiguous FK to the missing metric table. It adds that join, binds the metric
and includes the aggregate in the result. Conflicting ranking/limits, ambiguous owners/joins,
outer joins, subqueries, additional unknown columns, filters and unsafe statements are left
untouched. Both normal safety and structured requirement checks must approve the repair;
the graph validates it again. The reasoning trace records the repair. Validator feedback also
names real column owners outside the faulty query's FROM/JOIN list, and retry hints include
the known metric and FK conditions in both prompt styles.

The semantic path never silently executes an incomplete rule fallback. It also avoids the
optional external SQL fallback: that adapter does not consume the validated interpretation.
The existing optional fallback remains available for the legacy/simple path under its existing
configuration. Authentication, workspace/connection checks, system-database protection,
approved-audit SQL execution and database read-only transactions remain in place.

## Configuration

Set these in `ai-pipeline/.env`, then restart the AI service. Restart the backend to load
server-owned conversation context forwarding. Do not start a second listener on occupied port 8000.

```dotenv
HYBRID_INTENT=off
INTENT_TIMEOUT_SECONDS=60
SQL_TIMEOUT_SECONDS=60
PIPELINE_TIMEOUT_SECONDS=150
APP_TIMEZONE=UTC
INTENT_BUSINESS_DEFINITIONS={}
```

`HYBRID_INTENT=off` disables the intent-model call and uses the rule-based path. Default is off.
Complex semantic interpretation and automatic model-directed schema expansion require explicit
opt-in with `HYBRID_INTENT=on`. Simple rule-derived aggregate guidance/repair stays available
in both modes; this is deterministic and does not call an intent model.
`APP_TIMEZONE` is server-controlled; UTC needs no timezone package. IANA zones such as
`Asia/Karachi` need the OS database or Python `tzdata` on Windows; missing timezone data
returns a configuration error, not a guessed date. No timezone package is silently installed.

The optional glossary is server-managed JSON mapping terms to plain descriptions, for example
`{"struggling":"A grade with marks below 50."}` only when that is an established product
definition. It is bounded to 4,000 characters, never executed as SQL, and not accepted from
the browser. Existing caller-supplied synonym mappings remain supported separately; no new
glossary/synonym management UI or database migration was added.

Bounds: two interpretation calls **total**, including either invalid-output retry or expansion;
one total interpretation deadline (default 60 seconds, configurable 1–120); 1,800 generated
tokens per interpretation; 12,000 input tokens; 24,000 output characters; 16 candidate tables,
160 columns, 24,000 schema characters; catalog up to 80 tables/12,000 characters; three prior
questions of 1,000 characters each. Oversized context clarifies without guessing. The normal
backend HTTP timeout and SQL-generator attempt/token settings remain unchanged.

A shared local-generation lock prevents concurrent model generation. Timed-out interpreter
workers retain the lock until they finish; token-step deadline stopping is also installed.
A currently running native kernel/model load cannot be forcibly interrupted safely by Python.
Busy/model failure and timeout return ERROR; they are never presented as user ambiguity.

SQL generation also acquires this lock without queueing: a busy worker returns
`AI_MODEL_BUSY`. Each SQL call has a default 60-second deadline (configurable 1–120),
and the complete graph has a default 150-second deadline (configurable 1–165). Keep
the total budget below any custom backend `AI_TIMEOUT_MS`; its current default is 180
seconds. Cancellation is shared with a token-step stopping criterion, and timed-out partial
SQL is discarded. A native kernel already executing cannot be forcibly interrupted, so its
worker retains the lock until it stops; another request receives a busy response meanwhile.
The public health response includes `generation_busy` and `cpu_threads` for diagnosis.

Rule-derived simple aggregate requirements use a compact prompt rather than the full JSON
interpretation and generic complex-query instructions. This reduces input text without an
extra interpretation call. Actual latency improvement still requires live measurement after
restarting the service; deadlines control waiting and do not establish faster model inference.

## Compatible diagnostics and failures

Existing response/status fields are preserved. Optional `error_code` and internal
`semantic_diagnostics` fields were added to the AI service. The backend forwards `error_code`
and preserves it in history. Bounded routing diagnostics use the existing INTENT audit event,
so no new audit enum/migration is required. They contain reason codes, weighted coverage,
model-call count, expansion count, interpretation latency and validation outcome. SQL semantic
checks are listed in VALIDATED traces. Raw interpreter output and unrestricted prompts are
not logged.

| Situation | Existing status | Code |
|---|---|---|
| Unresolved schema name | CLARIFY | SCHEMA_AMBIGUITY |
| Undefined business meaning | CLARIFY | BUSINESS_AMBIGUITY |
| Missing/oversized authorized context | CLARIFY | INSUFFICIENT_SCHEMA_CONTEXT |
| Invalid output after bounded retry | ERROR | INVALID_INTENT_OUTPUT |
| Timeout, busy or unavailable local model | ERROR | INTENT_MODEL_UNAVAILABLE |
| SQL or total request deadline | ERROR | AI_GENERATION_TIMEOUT |
| Local SQL worker already occupied | ERROR | AI_MODEL_BUSY |
| Invalid server glossary/timezone configuration | ERROR | INTENT_CONFIGURATION_ERROR |

## Verification

The existing suites select `HYBRID_INTENT=off` to retain their original baseline assertions;
new hybrid tests explicitly turn it on. The shared test guard still prohibits real weight
loading. From the repository root:

```powershell
ai-pipeline/venv/Scripts/python.exe -m pytest ai-pipeline/tests -q
# Only hybrid routing, validation, integration and controlled comparison:
ai-pipeline/venv/Scripts/python.exe -m pytest ai-pipeline/tests/test_hybrid_intent.py ai-pipeline/tests/test_hybrid_comparison.py -q
# From backend/, no database setup or model calls:
node node_modules/jest/bin/jest.js --config jest.hybrid.config.cjs --runInBand
```

For backend integration use the ownership-verified disposable runner in `TESTING.md`.
`test_hybrid_comparison.py` optionally writes evidence to `HYBRID_COMPARISON_REPORT`. It gives
both paths the same queued SQL candidates and synthetic data, and separates schema selection,
condition checks, fixture results, clarification, safety, call counts and mocked wall time.
It is a controlled test of guard behavior, not real-Qwen accuracy or production latency.

## Limits

- The router is conservative but still heuristic. Unrecognized language may escape its patterns.
  Simple shapes outside the supported aggregate subset retain the previous semantic limitations; `semantic_complete` means the
  implemented completeness checks passed, not that the question's meaning has been proved.
- Schema metadata currently comes from the existing public PostgreSQL cache. Descriptions are
  included when already present; this feature does not fetch business rows or add a new catalog
  extraction system. Schema expansion cannot cross connections or recover uncached objects.
- Source phrase, operator/value anchors and structural checks detect specific omissions. They
  cannot prove equivalence to arbitrary natural language or fully verify a glossary's meaning.
- AST guards favor canonical PostgreSQL forms. Metric scopes use aggregate FILTER, ratios use
  typed operands, percent change uses `(current - previous) / NULLIF(previous,0) * 100`, and
  absence uses correlated NOT EXISTS. Equivalent CASE, anti-join, CTE/self-join or complex
  derived-query forms may be rejected for correction. FK equality checks are structural and
  do not prove join cardinality or uniqueness; the existing cache lacks composite-constraint
  grouping. Date ranges currently have calendar-date precision, not arbitrary time arithmetic.
- The local adapter was trained for SQL output. Reliable structured JSON from this particular
  checkpoint is **unverified** until real-model evaluation; invalid JSON fails explicitly.
  More rules or an LLM call alone do not establish improved accuracy.
