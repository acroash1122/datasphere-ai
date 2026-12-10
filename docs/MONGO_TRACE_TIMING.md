# MongoDB trace diagnosis and measured model timings

This follow-up corrects a quoted-input routing gap found after the initial
[MongoDB fast-path verification](MONGO_FAST_PLANNER.md).

## Original failure

Trace: `c88e05da-e789-4018-a7b0-9ca870700349`.

The saved QUESTION event includes a matching pair of outer Unicode curly double
quotes (U+201C and U+201D) around the entire ranked-sales question. The initial
whole-question rules did not normalize those wrappers, so this question was
unmatched and called Qwen. This was an input-normalization bug, not evidence of
missing MongoDB fields or a database execution timeout.

The actual backend timing record shows:

| Measurement | Observed |
|---|---|
| Route | `qwen` |
| Planning | 85755.89 ms |
| Upstream Python HTTP request | 85735.90 ms |
| Total controller time | 85942.55 ms |
| Upstream HTTP status | 504 |
| Final outcome/category | `planner_failed` / `timeout` |
| Compilation or Mongo execution | Did not run |
| Separate model-load/wait and generation time | Not recorded in that version; cannot be recovered retroactively |

The upstream HTTP duration includes service handling, prompt preparation, and
model work. It must not be called generation time. This trace proves an upstream
timeout, not a busy-model response. Busy is a distinct Python HTTP 503 response.

## Fix and live rule verification

The pure rules module now removes a matching pair of quotation marks around the
whole question (straight double/single or curly double/single). It preserves
internal quoted values, negation, filters, and extra constraints. Both structured
rules and existing direct shortcuts use this normalization. The original question
is still preserved for audit/history and display.

The EXACT saved question was sent to the running backend again, including its
curly quotes. It returned North, 1200 in 591 ms at the HTTP client boundary.
New trace: `f1b31522-e074-446c-8bad-1bef6a12e012`.

Its log records `structured_rule`, planning 5.53 ms, validation/compilation 4.14 ms,
execution 268.66 ms, and controller total 372.16 ms. There is no upstream request
or generation duration because Qwen did not run. Client elapsed time additionally
includes HTTP/authentication overhead.

## New model timing measurements

`ai-pipeline/mongo_timing.py` uses Python `time.monotonic()` for per-request stages.
`mongo_planner.py` instruments actual operations, and `/mongo/plan` correlates them
with the backend's `X-Trace-Id` (validated as a UUID). Only safe numeric timings
travel back in the internal `X-Mongo-Planner-Timing` response header, on success
and on busy/timeout/error responses.

The existing backend `mongo_request_timing` summary now optionally includes
`python_durations_ms`:

- `model_slot_ms`: time attempting the generation slot. It does not queue; contention
  is rejected immediately as busy. There is no unmeasured queue wait disguised here.
- `model_load_wait_ms`: time inside `load_model()`, including loading or waiting for
  another loader; near zero when the model is already loaded.
- `prompt_prepare_ms`: chat-template, tokenization, and input preparation.
- `generation_ms`: the actual `model.generate()` interval, including prefill and
  token generation. This does not include model loading or the HTTP round trip.
- `plan_parse_ms`: output decoding/structured-plan parsing.
- `total_ms`: Python endpoint handling time from entry into timing, excluding
  authentication performed before it.

These are distinct from the backend's `durations_ms.upstream_request_ms`, which
measures the whole HTTP call. Never add Python stage times to that HTTP duration;
they are nested measurements using a different monotonic clock. Stages which did
not run remain absent, not zero. If the backend times out before receiving Python
headers, its summary cannot include Python measurements; Python can still log its
own `mongo_model_timing` event later under the same trace ID.

Python emits one safe JSON log record named `mongo_model_timing` with the trace ID,
stages and an allowlisted outcome (`planned`, `no_plan`, `busy`, `timeout`,
`invalid_output`, or `error`). No prompts, model output, exception details, service
keys, or credentials are included. Backend parsing rejects oversized/malformed
headers and only accepts known finite nonnegative numeric timing fields.

The verified project's AI service on port 8000 was restarted offline to load this
instrumentation and its existing cached model. It is running in the background.
Startup and Python timing logs are at
`artifacts/mongo-fast-planner/ai-telemetry.out.log` and `ai-telemetry.err.log`.
Combined backend timings remain in the existing Winston logs. No timeouts, prompt
content, SQL flow, dependency versions, or trained weights were changed.

## Verification

- `node artifacts/mongo-fast-planner/run-trace-tests.cjs`: **8 suites, 154 tests passed**.
  This uses the repository runner's environment and ownership checks against a NEW
  disposable PostgreSQL cluster, never the working application database. The
  cluster `20261210T093847495Z-8fadee` has been stopped, retaining its evidence.
- From `ai-pipeline/`: `venv/Scripts/python.exe -m pytest tests/test_mongo_timing.py tests/test_inference_limits.py tests/test_pipeline.py tests/test_readiness.py -q --basetemp <new workspace artifact directory> --junitxml ../artifacts/mongo-fast-planner/python-trace-tests.xml`:
  **62 passed**. Model generation is controlled by fakes in those tests.
- New tests cover the exact curly-quoted ranking, matching straight/single quote
  wrappers, preservation of extra conditions, Qwen bypass, success/failure timing
  propagation, busy without loading/generation, generation timeout, invalid output,
  and missing generation times on load failures. Existing SQL, saved-insight,
  conversation, and dashboard regressions still pass.

The first broader Python run encountered a Windows permission error in pytest's
shared temporary directory. It was rerun successfully using a fresh workspace
artifact directory; this was a test-environment issue, not a product failure.
## Live generation timing verification

After the cached model finished loading, a deliberately unmatched but explicit
question (`Count orders grouped by region.`) exercised the real Qwen endpoint.
Trace: `98cb4dec-0ff5-46de-8d3e-bb0a99a739c5`.

The same trace is present in Python's `mongo_model_timing` and the backend's
`mongo_request_timing`, with the following actual measurements:

| Measurement | Live value |
|---|---|
| Route | `qwen` |
| Model-slot acquisition | 9.38 ms; nonblocking |
| Model load/wait | 0.16 ms; model already loaded |
| Prompt preparation | 477.95 ms |
| Model generation, including prefill | 64961.60 ms |
| Python time at response-header snapshot | 65563.81 ms |
| Backend HTTP wait for Python | 67566.73 ms |
| Backend planning | 67598.04 ms |
| Backend controller total | 67971.23 ms |
| HTTP client elapsed | 70680 ms |
| Upstream HTTP / final category | 504 / timeout |
| MongoDB execution | Not attempted |

Python's final log snapshot reports 65801.07 ms total, taken slightly later than
the response-header snapshot. Individual completed stage measurements are the
same in both records. Python, backend, and client boundaries differ; their totals
must not be added together or treated as equivalent.

This confirms that the new instrumentation is active in the running services,
including on timeout responses. It identifies model generation as the dominant
cost for this particular unmatched question, not MongoDB execution, model loading,
or a model queue. It does not retroactively determine the generation time of the
original trace, and it does not establish performance for all unmatched questions.
The original quoted ranked-sales question bypasses this path after normalization.

Local evidence: `artifacts/mongo-fast-planner/live-generation-trace.json`, the
Python stderr log named above, and the normal backend Winston log.

## Order-value ranking wording follow-up

Trace `29e1c17b-abda-4625-9f45-59c05893fd43` contained
`Show the top 2 regions by total order value.` without quotation wrappers.
The narrow initial grammar had no rule for that wording. It reached Qwen, spent
63118.09 ms generating, and returned an upstream 504. Model load/wait was 0.56 ms;
prompt preparation was 231.91 ms; backend total was 64436.27 ms. MongoDB did not run.

The pure rules planner now supports top/bottom N regions by total order value,
optionally restricted to an explicitly named status and/or month. With no filters,
it sums `orders.total` across ALL orders, not just completed/shipped orders. Every
plan still goes through the existing compiler. The full-question anchor prevents
silently dropping exclusions, negations, other numeric conditions, or date ranges.
Missing schema fields remain unmatched; unknown wording still goes to Qwen once.

The exact saved question now executes through the running backend in 700 ms:
North 23950, East 21375. These totals were independently checked by reading the
24-order demo with the configured MongoDB account and summing each region in
JavaScript, separately from the generated MongoDB aggregation pipeline.
Success trace: `cdf637f0-c9f2-462c-ab7a-b5a2fde2d5a5`.
The backend summary shows `structured_rule` with no upstream/model timing.
Evidence: `artifacts/mongo-fast-planner/order-value-live.json`.

Targeted verification command:
`node backend/node_modules/jest/bin/jest.js --config backend/jest.mongo-unit.config.cjs --runInBand`
Result: **2 suites, 38 tests passed**. New tests cover all-order semantics, exact
compiled grouping/sort/limit, quoted input, optional status/month preservation,
bottom ranking, unsupported extra constraints, invalid months/limits and missing
measure fields. No model, timeout, dependency, or frontend changes were needed.
