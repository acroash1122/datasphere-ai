# DataSphere AI — 60% Implementation Progress

Source plan: `DataSphere AI — 60% Implementation Plan.pdf`. Contract: [API_CONTRACT.md](API_CONTRACT.md).
Read this file at the start of every session; update the row at the end.

Status values: `Done` · `Done (code) — needs DB` (implemented + unit-tested, gate needs a live DB run) · `In progress` · `Not started` · `Blocked` (reason in Notes).

| Step | What | Done when | Status | Notes |
|---|---|---|---|---|
| B1 | Register, login, bcrypt 12, JWT 60 min, lockout, roles, user mgmt | Already working | Done | |
| B2 | PG connection test, AES credential encryption, schema extraction + cache, viewer | Already working | Done | |
| B3 | Intent agent (GPT-4o) with clarification < 0.70 | Already working | Done | Replaced by 2.4 |
| B4 | LangGraph pipeline intent → planner → Qwen generator; trace in UI | Already working | Done | |
| B5 | Helmet, rate limiting, internal service key | Already working | Done | |
| 0.1 | Git: .gitignore, first commit, push | Repo pushed; no secrets/weights in history | Done (local) | Local repo, branch `feat/60-percent`; 0 secrets/weights committed. Push deferred (your decision). |
| 0.2 | Split/pin requirements, .env.example, README | Fresh venv installs from README | Done (code) — needs fresh-clone check | Pinned `requirements.txt` + `requirements-gpu.txt`, `.env.example` for both services, ai-pipeline README. |
| 0.3 | CPU fallback, GET /health, 90 s timeout | /health reports device on a no-GPU laptop | Done (code) — E2E pending | CPU branch (bf16 + merge_and_unload), background load, `/health` reports device; Node→FastAPI timeout 90 s. |
| 0.4 | Seeded demo DB + datasphere_ro | Seed runs; datasphere_ro cannot INSERT | Done | `npm run seed:demo` → 13/13 checks; datasphere_ro INSERT denied. |
| 1.1 | Workspaces migration, workspaceId in JWT, scoped queries | Editor sees Admin's connection | Done | Workspaces migration + backfill, workspace_id in JWT, scoped queries (Jest). |
| 1.2 | requirePermission() + role matrix | RBAC matrix tests pass | Done | `requirePermission()` + matrix; rbac.test.js matrix passes. |
| 1.3 | loadConnection on every :id route | Cross-workspace request → 404 | Done | `loadConnection` on every :connectionId route; ownership.test.js → 404. |
| 1.4 | Config-object connections, SSL toggle, write-privilege warning | Password containing @ connects | Done | pg config objects (no URI), SSL toggle, write-privilege warning. `@`/`:` proven passed verbatim (test cluster is trust-auth). |
| 1.5 | Schema refresh (hash), edit (re-test), soft delete | Unchanged refresh → "No changes" | Done | SHA-256 refresh ("No changes"), edit re-tests first, soft delete. Also fixed: read-only roles saw no PK/FK. |
| 2.1 | Chat template at inference, training system prompt | Demo questions return parseable SQL | Done | Chat template default; NL2SQL.ipynb Rules prompt kept as PROMPT_STYLE=notebook; notebook refine_sql runs for both (sql_repair.py). |
| 2.2 | test.jsonl (Spider dev) + pg_test.jsonl (50) | Both frozen, never trained on | Done | test.jsonl (1,034 Spider dev) + pg_test.jsonl (50, all golds run) frozen with sha256 manifest. ⚠ valid.jsonl == Spider dev (old eval loss was on the test set). |
| 2.3 | Baseline eval checkpoint-200 vs 875 | Metrics table with real numbers | In progress | checkpoint-875 direct model eval on pg_test (50, CPU, chat): 100% valid SQL, 100% SELECT-only, 46% EX, 10% normalised exact match, 35.756 s/question. Full-pipeline run remains 68% EX / 94% approved / 0 external calls. checkpoint-200 artifact and Spider model run are still pending. |
| 2.4 | Local schema linker + FK join planner replace GPT-4o | Pipeline runs with network off, LLM_FALLBACK=off | Done (code) — E2E pending | schema_linker.py + FK BFS join planner; zero external calls by default. |
| 2.5 | Optional: GGUF Q4 + llama.cpp | CPU < 10 s/question | Not started | Optional |
| 2.6 | Retrain with early stopping + PG targets | Best ckpt auto-picked; EX recorded | Not started | Needs GPU (Colab) + your approval (ground rule 6) |
| 3.1 | validator.py + test_validator.py | 30-query destructive set all BLOCKED | Done | 30/30 destructive set BLOCKED; 164 validator tests. |
| 3.2 | Validator node + self-correction loop (max 3) | 80% of FIXABLE → APPROVED on pg_test | In progress | FIXABLE→APPROVED 6/9 (67%) — below the 80% gate; 3/50 FAILED after 3 attempts. |
| 4.1 | audit_events migration + immutability triggers | UPDATE on audit_events fails in a test | Done | UPDATE/DELETE/TRUNCATE on audit_events rejected (audit.test.js). |
| 4.2 | Trace ID flow Node → FastAPI, events per stage | One question → complete event chain | Done | X-Trace-Id flow; ordered chain QUESTION→…→EXECUTED under one trace (mocked AI). |
| 5.1 | executeReadOnly, per-connection pools, error mapping | Bypassing DELETE fails with 25006 | Done | Bypassing DELETE fails with 25006 even as superuser; 57014 timeout; 1,000-row cap. |
| 5.2 | POST /api/ask + rerun by trace ID | Raw SQL in request body is ignored | Done | /api/ask + /api/queries/:traceId/rerun; client SQL ignored (tested). |
| 5.3 | Results grid (50/page) + CSV export | 1,000-row result paginates and exports | Done (UI) — live check pending | 50/page grid + CSV export (Vitest). |
| 6.1 | recommendChart + Vitest | Line/bar/pie/KPI/table tests pass | Done | recommendChart + Vitest (line/bar/pie/KPI/table). |
| 6.2 | ChartView (Recharts) + manual override | 3 demo questions render right charts | Done (UI) — live check pending | ChartView (Recharts) + override picker. |
| 6.3 | Local template insights | Every chart has an insight; zero API calls | Done | Template insights, zero API calls (Vitest). |
| 6.4 | saved_insights + Viewer page | Viewer opens a chart an Editor pinned | Done (code) — live check pending | saved_insights API + Insights pages; insights.test.js. |
| 6.5 | Admin audit-log viewer + CSV | Blocked demo trace visible end to end | Done (code) — live check pending | Audit API + viewer + CSV export. |
| 7.1 | AES-256-GCM + re-encryption script | Tampered ciphertext rejected | Done | AES-256-GCM (v2 format), legacy CBC decrypt, tamper rejected, re-encryption script. |
| 7.2 | GitHub Actions CI (Jest, pytest, Vitest) | Green on push | Configured; hosted pass unverified | Deterministic jobs plus isolated controlled-AI browser job; local evidence in docs/TEST_REPORT.md. |
| 7.3 | SDD alignment checklist | Every item ticked | Not started | |
| 7.4 | Demo rehearsal ×2, network off | Script < 6 min | Not started | Must be done by you |

## Decisions (from you, 2026-10-13)
- Git: **local only for now** — push/CI-green deferred until you add a remote.
- Retraining (2.6): **prepare a Colab notebook**; you run it, drop the best checkpoint into `ai-pipeline/output/`, then it gets evaluated.
- Self-registration **creates a new workspace** with the registrant as Admin.

## Session log
- **2026-10-13** — Read plan + SDD + code. Env: no GPU, PostgreSQL 18 local, Node 24, Python 3.13 venv. `backend/.env` system-DB password does not authenticate → DB-dependent gates pending. Git initialised, baseline committed. Wrote `docs/API_CONTRACT.md` (adaptations: UUID ids, Umzug migrations, `ai-pipeline/` path, self-registration creates a workspace).
- **2026-10-13 (build)** — Build workflow (10 agents) done: 746 tests green (pytest 269+33, Jest 319, Vitest 125). Committed `04d081d`..`15d74cd` on `feat/60-percent`. Review→verify→fix + CI + Colab kit + live E2E workflow started.
- **2026-10-14** — Integrated NL2SQL.ipynb (Rules prompt + refine_sql, `4e89b80`). Real-model A/B on pg_test (full pipeline, CPU): chat 62% EX vs notebook 52% → chat is default, notebook selectable (`363c0c0`). Fixed 6 schema-linker false clarifications (mock ceiling 88% → 100%). Review/CI/Colab workflow did not run (usage limit) — still to do. Backend `npm run dev` fails on the user's 5432 password (pre-existing); options given.
- **2026-10-14** — Legacy users-table migration 0007 applied to the real DB (`f8fc75c`); ahsan@gmail.com promoted to Admin. Re-measured: 68% EX end-to-end (`pipeline_checkpoint-875_chat_pg_v2.json`).
- **2026-10-15** — Completed direct checkpoint-875 model evaluation on all 50 `pg_test` questions: 100% valid SQL, 100% SELECT-only, 46% EX, 10% exact match, 35.756 s/question on CPU. Saved `ai-training/reports/eval_checkpoint-875_pg.json`. Checkpoint-200 is not present, so 2.3 remains in progress.
