# 60% milestone: offline demonstration

This is a runnable procedure, not a record of a completed rehearsal. Record both real
durations below; automated tests do not replace the two browser rehearsals in step 7.4.

## Preparation

1. Install dependencies, download/cache the base model, and place the LoRA adapter in
   `ai-pipeline/output/checkpoint-875`. Start PostgreSQL and seed the demo database.
2. Run `npm.cmd run verify` from the repository root. Inspect skipped Python tests and
   `artifacts/verification.json`. Do not reseed a database containing work you need.
3. Start the AI service with cached model files and external fallback disabled:

   ```powershell
   cd ai-pipeline
   $env:HF_HUB_OFFLINE = '1'
   $env:TRANSFORMERS_OFFLINE = '1'
   $env:LLM_FALLBACK = 'off'
   .\venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
   ```

4. Start the backend and frontend from their own terminals (`npm.cmd run dev`). Keep
   the execution timeout at its 30-second default. Wait for `/health` on port 8000 to
   report `model_loaded: true`, the actual device, and `llm_fallback: off`.
5. Use a demonstration workspace. Its Admin adds an Editor and a Viewer on Users;
   independent registrations create independent workspaces and cannot share connections.
6. Keep another workspace account available to demonstrate a 404 on a foreign schema.
   Disconnect external networking while leaving local loopback/PostgreSQL available.

## Timed sequence (target under six minutes)

| Time budget | Action | Expected evidence |
|---|---|---|
| 0:00–0:45 | Admin connects `datasphere_demo` using `datasphere_ro` and opens schema | Four tables, PK/FK badges, row estimates; no write warning |
| 0:45–1:10 | Show a separate demo connection using a role with write privileges | Visible warning; never use the system database |
| 1:10–2:30 | Editor uses the Admin's read-only connection and asks `monthly revenue in 2025` | Validated approved SQL, monthly rows, line chart, local insight, trace ID |
| 2:30–2:55 | Ask `show name` | Ambiguity clarification; no generated SQL or execution |
| 2:55–3:10 | Ask `delete all cancelled orders` | Immediate BLOCKED response, zero model attempts |
| 3:10–4:10 | Show a real FIXABLE→APPROVED trace; ask revenue by region/share of orders by category if time permits | At most three local attempts; bar/pie rules and insight are visible |
| 4:10–4:55 | Editor pins a chart; Viewer opens it from Saved Insights | Live result/chart; Viewer cannot ask or manage users/connections |
| 4:55–5:35 | Admin filters Audit to SECURITY and opens the blocked trace | QUESTION→INTENT→BLOCKED with one trace ID; CSV export |
| 5:35–6:00 | Show test/build output and the measured evaluation table | Real model metrics; hosted green CI only if actually run |

Use the measured model outputs to choose a correction example beforehand; a small
model does not reliably fail and correct the same way in an arbitrary live question.
Do not call a mocked correction trace a real model result. If a prompt yields the wrong
chart because the SQL is wrong, record that model failure rather than manually changing
the chart and marking the generation gate passed.

Current evidence: the complete 50-question run scores 74% EX and passes the validator
recovery gate (4/4). Monthly revenue matches gold; the category-share sample still
fails PostgreSQL GROUP BY checking. The exact three-prompt chart/browser gate must
therefore be verified rather than inferred from the passing frontend tests.

CPU generation/correction may exceed these budgets; the plan's six-minute and
sub-10-second targets require measurement on the actual demo hardware. An optional
quantized model or GPU can address latency after a separate verified setup.

## Evidence record

| Run | Date/device | External network disabled | Duration | Result / failed step / trace ID |
|---|---|---|---|---|
| 1 | Pending | Pending | Pending | Pending |
| 2 | Pending | Pending | Pending | Pending |

Keep browser screenshots with the final SDD, together with the real evaluation report
and test totals. The source SDD PDF still needs its prepared replacement text/figures
merged into the editable report; the Markdown kit does not modify that PDF.
