# First-query timeout investigation

User question: `Show the top 5 courses by average marks.` It was the first question
after starting the service. This uses rule-derived interpretation, with no extra intent call.

Verified observations:

- Backend `AI_TIMEOUT_MS=180000`; its timeout catch generates the reported UI message.
- Live health reported an already-loaded CPU model using bfloat16. Recorded startup load
  was approximately 32–34 seconds. Startup loading is distinct from request generation time.
- Local CPU: Intel Core i5-1235U, 12 logical CPUs. Total RAM 7.65 GiB; free RAM around
  1 GiB during inspection. Memory pressure can affect performance; paging was not measured
  reliably and is not asserted as the exact cause.
- One controlled call to the existing AI service used synthetic course/enrollment/grade
  metadata, the same prompt, and no database execution. It did not return within **190.192
  seconds**. See `simple-live-profile.json`. No attempt/stage breakdown was received, so
  the exact split between token generation, retries and waiting is not known.
- SQL generation previously waited on an unbounded lock and had no internal wall-time
  deadline. Backend request expiration did not cancel its worker. Work could therefore
  continue after the browser saw a timeout and make subsequent calls wait.

Targeted changes:

1. Compact rule-derived simple aggregate prompts while retaining measure ownership, SELECT
   projection, grouping, order and limit. Complex interpretation remains structured JSON.
2. Reject busy local SQL generation instead of queueing indefinitely.
3. Add a per-SQL deadline (60 s default, 1–120 configurable) and a total pipeline deadline
   (150 s default, 1–165 configurable), below the current backend timeout.
4. Propagate cancellation through context-local controls to the worker's token-step stopping
   criterion. Discard timed-out model output before decoding, validation or execution.
5. Preserve the model lock until its worker actually finishes, including late native kernels.
6. Return explicit `AI_GENERATION_TIMEOUT` / `AI_MODEL_BUSY` errors with compatible backend
   messages. Add `generation_busy` and `cpu_threads` to health diagnostics.

Principal files: `local_inference.py`, `agents/generator_agent.py`, `nl2sql_service.py`,
`graph.py`, `main.py`, `.env.example`, backend `ask.controller.js`, and their tests.

Commands executed:

```powershell
# Repository root: one live call to existing service, synthetic metadata, no SQL execution.
node reports/hybrid-intent-20261022/profile-simple-live.cjs
# From ai-pipeline/: all model calls in these tests are mocked.
.\venv\Scripts\python.exe -m pytest tests/test_inference_limits.py tests/test_nl2sql_service.py tests/test_simple_aggregate.py -q
.\venv\Scripts\python.exe -m pytest tests -q --junitxml=../reports/hybrid-intent-20261022/inference-timeout-tests.xml
# From backend/: no database reset or database access in these focused unit tests.
node node_modules/jest/bin/jest.js --config jest.hybrid.config.cjs --runInBand
node --check src/controllers/ask.controller.js
```

Results: **486 AI tests passed**, including deadline, cancellation, retained-lock, no-decode
of partial output, compact guidance and busy/error behavior. **7 focused backend tests passed**,
including no SQL execution for both new error types. Existing generator return keys were
preserved after an initial regression test caught extra diagnostic keys. Original assertions
were retained. The earlier full backend suite is not claimed as rerun for this follow-up.

The existing application services were not restarted by this work, and no second model was
loaded. Restart the existing AI service and backend to apply changes. A new live request is
needed to measure latency after the changes. No improved live speed or model accuracy is
claimed. CPU inference, first-generation overhead, memory pressure and validation retries can
still make requests slow; the new budgets make this explicit rather than allowing indefinite
waiting. Native kernels cannot be safely interrupted mid-operation by these Python controls.
