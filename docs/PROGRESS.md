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
| 0.1 | Git: .gitignore, first commit, push | Repo pushed; no secrets/weights in history | In progress | Local repo + baseline commit `8d88920` done (66 files, 0 secrets). Push needs a remote from you. |
| 0.2 | Split/pin requirements, .env.example, README | Fresh venv installs from README | Not started | |
| 0.3 | CPU fallback, GET /health, 90 s timeout | /health reports device on a no-GPU laptop | Not started | Dev machine has no GPU (i5-1235U, 7.7 GB RAM) |
| 0.4 | Seeded demo DB + datasphere_ro | Seed runs; datasphere_ro cannot INSERT | Not started | |
| 1.1 | Workspaces migration, workspaceId in JWT, scoped queries | Editor sees Admin's connection | Not started | |
| 1.2 | requirePermission() + role matrix | RBAC matrix tests pass | Not started | |
| 1.3 | loadConnection on every :id route | Cross-workspace request → 404 | Not started | |
| 1.4 | Config-object connections, SSL toggle, write-privilege warning | Password containing @ connects | Not started | |
| 1.5 | Schema refresh (hash), edit (re-test), soft delete | Unchanged refresh → "No changes" | Not started | |
| 2.1 | Chat template at inference, training system prompt | Demo questions return parseable SQL | Not started | |
| 2.2 | test.jsonl (Spider dev) + pg_test.jsonl (50) | Both frozen, never trained on | Not started | |
| 2.3 | Baseline eval checkpoint-200 vs 875 | Metrics table with real numbers | Not started | checkpoint-200 is not on disk — only 875 can be evaluated locally |
| 2.4 | Local schema linker + FK join planner replace GPT-4o | Pipeline runs with network off, LLM_FALLBACK=off | Not started | |
| 2.5 | Optional: GGUF Q4 + llama.cpp | CPU < 10 s/question | Not started | Optional |
| 2.6 | Retrain with early stopping + PG targets | Best ckpt auto-picked; EX recorded | Not started | Needs GPU (Colab) + your approval (ground rule 6) |
| 3.1 | validator.py + test_validator.py | 30-query destructive set all BLOCKED | Not started | |
| 3.2 | Validator node + self-correction loop (max 3) | 80% of FIXABLE → APPROVED on pg_test | Not started | |
| 4.1 | audit_events migration + immutability triggers | UPDATE on audit_events fails in a test | Not started | |
| 4.2 | Trace ID flow Node → FastAPI, events per stage | One question → complete event chain | Not started | |
| 5.1 | executeReadOnly, per-connection pools, error mapping | Bypassing DELETE fails with 25006 | Not started | |
| 5.2 | POST /api/ask + rerun by trace ID | Raw SQL in request body is ignored | Not started | |
| 5.3 | Results grid (50/page) + CSV export | 1,000-row result paginates and exports | Not started | |
| 6.1 | recommendChart + Vitest | Line/bar/pie/KPI/table tests pass | Not started | |
| 6.2 | ChartView (Recharts) + manual override | 3 demo questions render right charts | Not started | |
| 6.3 | Local template insights | Every chart has an insight; zero API calls | Not started | |
| 6.4 | saved_insights + Viewer page | Viewer opens a chart an Editor pinned | Not started | |
| 6.5 | Admin audit-log viewer + CSV | Blocked demo trace visible end to end | Not started | |
| 7.1 | AES-256-GCM + re-encryption script | Tampered ciphertext rejected | Not started | |
| 7.2 | GitHub Actions CI (Jest, pytest, Vitest) | Green on push | Not started | |
| 7.3 | SDD alignment checklist | Every item ticked | Not started | |
| 7.4 | Demo rehearsal ×2, network off | Script < 6 min | Not started | Must be done by you |

## Decisions (from you, 2026-10-13)
- Git: **local only for now** — push/CI-green deferred until you add a remote.
- Retraining (2.6): **prepare a Colab notebook**; you run it, drop the best checkpoint into `ai-pipeline/output/`, then it gets evaluated.
- Self-registration **creates a new workspace** with the registrant as Admin.

## Session log
- **2026-10-13** — Read plan + SDD + code. Env: no GPU, PostgreSQL 18 local, Node 24, Python 3.13 venv. `backend/.env` system-DB password does not authenticate → DB-dependent gates pending. Git initialised, baseline committed. Wrote `docs/API_CONTRACT.md` (adaptations: UUID ids, Umzug migrations, `ai-pipeline/` path, self-registration creates a workspace).
