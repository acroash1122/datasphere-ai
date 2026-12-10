# DataSphere AI

<!-- CI badge: replace OWNER/REPO after pushing to GitHub -->
<!-- ![CI](https://github.com/OWNER/REPO/actions/workflows/ci.yml/badge.svg) -->

Ask questions about your PostgreSQL data in plain English and get validated, read-only
SQL, live results, a chart and a short summary. The AI runs locally (a fine-tuned
Qwen2.5-Coder-1.5B + LoRA adapter); the default pipeline makes no external API calls.

```
question ─► schema linker ─► FK join planner ─► Qwen + LoRA ─► SQL validator ─► corrector (≤3 tries)
                                                                  │ APPROVED
            chart + summary ◄─ results ◄─ read-only execution ◄───┘   (every step audited)
```

| Folder | What it is | Port |
|---|---|---|
| `backend/` | Node 24 + Express API: auth, workspaces, RBAC, connections, execution, audit | 5000 |
| `frontend/` | React 18 + Vite + Tailwind + Recharts | 5173 |
| `ai-pipeline/` | Python FastAPI + LangGraph: linker, generator, validator ([README](ai-pipeline/README.md)) | 8000 |
| `ai-training/` | Test sets, evaluation scripts, reports, retraining kit | — |
| `docs/` | [Progress tracker](docs/PROGRESS.md), [API contract](docs/API_CONTRACT.md), plan | — |

## Requirements

- Node.js 24, Python 3.13, PostgreSQL 14+ (18 tested)
- ~8 GB RAM. No GPU needed: on CPU an answer takes ~20–40 s; with an NVIDIA GPU a few seconds.
- The fine-tuned adapter (not in git, ~37 MB) at `ai-pipeline/output/checkpoint-875/`.
  The ~3 GB base model downloads from Hugging Face on first start, then works offline.

## Setup (once)

**1. System database.** The backend stores users, connections, the schema cache and the
audit log here. Create an empty database; tables are created by migrations on first start.
```sql
CREATE DATABASE datasphere_system;
```

**2. Backend**
```powershell
cd backend
npm.cmd ci
Copy-Item .env.example .env
```
Edit `backend/.env`:
- `SYSTEM_DB_*`: the database from step 1.
- `JWT_SECRET`: any long random string.
- `ENCRYPTION_KEY`: 64 hex characters. Generate one with
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  Keep it safe: it decrypts the stored database passwords.
- `AI_SERVICE_SECRET`: any long random string. It must equal `API_SECRET_KEY` in `ai-pipeline/.env`.

**3. AI service**
```powershell
cd ai-pipeline
py -3.13 -m venv venv
.\venv\Scripts\python.exe -m pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
.\venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env        # set API_SECRET_KEY = backend's AI_SERVICE_SECRET
```
Details, GPU install and settings: [ai-pipeline/README.md](ai-pipeline/README.md).

**4. Frontend**
```powershell
cd frontend
npm.cmd ci
```

**5. Demo database (optional, recommended).** A seeded store database
(customers, products, orders, order_items; ~5k rows) plus a SELECT-only login `datasphere_ro`:
```powershell
cd backend
$env:DEMO_DB_PORT = "5432"; $env:DEMO_DB_ADMIN_PASS = "<your postgres password>"
npm.cmd run seed:demo
```
See [backend/scripts/demo-db/README.md](backend/scripts/demo-db/README.md).

## Run (three terminals)

```powershell
cd ai-pipeline; .\venv\Scripts\python.exe start.py   # starts the AI service or detects an existing instance
cd backend;  npm.cmd run dev
cd frontend; npm.cmd run dev
```
Open http://localhost:5173. `http://localhost:8000/health` shows `"model_loaded": true` when the AI is ready.

AI Chat displays model readiness and enables Ask once loading finishes. The backend
allows 180 seconds for AI generation (`AI_TIMEOUT_MS=180000` in `backend/.env`),
and the browser allows 220 seconds including database execution. Restart the backend
after changing environment settings. Saved conversations can be opened while the
model loads. Readiness polling also warms a lazy model in the background.

Administrators invite teammates from Users; recipients activate their accounts using
a single-use email link. Configure SMTP and `INVITATION_APP_URL` as described in
[Email invitations](docs/EMAIL_INVITATIONS.md). The UI calls the existing `ROLE_EDITOR`
role **Analyst**, with its permissions unchanged. Without SMTP configuration,
invitation submission reports a failure and remains available for resend/revoke.

The Windows commands use `npm.cmd` and the venv interpreter directly, so PowerShell's
script execution policy does not block npm or virtual-environment activation. On Unix
use `npm` and `venv/bin/python`.

If sign-in or registration reports that the server is unavailable, check the backend terminal first.
The backend loads `backend/.env` regardless of the launch directory and reports missing database
settings or `JWT_SECRET` before starting. Set `SYSTEM_DB_HOST`, `SYSTEM_DB_NAME`,
`SYSTEM_DB_USER`, and `SYSTEM_DB_PASS` to your PostgreSQL credentials, ensure that database
exists, then restart the backend. The AI service is not required for sign-in or registration.

**First use:** register. Registering creates your own workspace with you as its **Admin**.
Then add a connection (for the demo DB: database `datasphere_demo`, user `datasphere_ro`,
password `datasphere_ro_demo`), add Editors/Viewers on the **Users** page, and ask questions in **AI Chat**.

Use a read-only database login for connections. The app warns when a login can modify data.
Never connect the app's own `datasphere_system` database as a data source.

## Roles

| | Admin | Editor | Viewer |
|---|---|---|---|
| Manage users, create/edit/delete connections | ✔ | | |
| View connections and schema | ✔ | ✔ | ✔ |
| Refresh schema | ✔ | ✔ | |
| Ask questions | ✔ | ✔ | |
| Pin charts to Saved Insights | ✔ | ✔ | |
| View Saved Insights | ✔ | ✔ | ✔ |
| View audit log | ✔ | | |

## Safety model

- **Validator**: SQL is parsed into a syntax tree. Anything that isn't a single SELECT is blocked,
  including hidden `DELETE`s in CTEs, `SELECT INTO`, stacked statements and dangerous functions.
  It adds `LIMIT 1000`.
- **Execution**: a read-only session, `BEGIN READ ONLY`, 30 s timeout, always `ROLLBACK`.
  The server only runs SQL the validator approved and recorded; it never runs SQL sent by the browser.
- **Credentials**: AES-256-GCM encrypted at rest. Passwords are bcrypt-hashed (cost 12).
  JWT sessions last 60 min. Accounts lock for 15 min after 5 failed logins.
- **Audit**: every question, generated query, block and execution is an append-only
  `audit_events` row under one trace ID. A database trigger rejects UPDATE/DELETE.

## Tests

Run all four suites and the production frontend build from the repository root:

```powershell
npm.cmd run verify
```

Install `ai-pipeline/requirements-test.txt` in the AI virtual environment first.
The PostgreSQL test cluster and seeded demo database must be available (defaults:
`localhost:5433`, system database `datasphere_test`, demo database `datasphere_demo`).
Backend tests reset only the configured test database; its name must include `test`.
`npm.cmd test` runs the same suites without the build. Results are written to
`artifacts/verification.json`. On Linux/macOS use `npm`; for another Python environment
set `DATASPHERE_TEST_PYTHON` to the interpreter's full path.

Individual suites:

```powershell
cd backend;   npm.cmd test                                            # Jest + Supertest (needs PostgreSQL; see backend/.env.example TEST_DB_*)
cd frontend;  npm.cmd test                                            # Vitest
cd ai-pipeline; .\venv\Scripts\python.exe -m pytest tests -q          # pytest (never loads the model)
cd ai-training; ..\ai-pipeline\venv\Scripts\python.exe -m pytest tests -q
```

To check the actual Express-to-FastAPI HTTP connection, role isolation and audit flow:

```powershell
npm.cmd run smoke:wire
```

This starts/stops a temporary local FastAPI service with model preloading and external
fallback disabled. It uses real schema extraction and the disposable test database,
creates isolated test users/connections without resetting that database, and checks
seven access/blocked/clarification/trace conditions. It does not measure model answers.
Report: `artifacts/wire-smoke.json`. The next normal test run resets the test fixtures.
This smoke command needs the AI runtime requirements, including `uvicorn`.

## Evaluation

```powershell
cd ai-training\scripts
..\..\ai-pipeline\venv\Scripts\python.exe evaluate_pipeline.py      # 50 questions through the full pipeline
..\..\ai-pipeline\venv\Scripts\python.exe evaluate_model.py --dataset pg
```
The final complete 50-question run (checkpoint-875, CPU, cached/offline) measured
**74% execution accuracy**, 100% validator approval, 4/4 FIXABLE cases recovered within
three attempts, zero external inference calls, and 41.43 s mean latency. Three approved
queries still failed database execution; approval is not a guarantee of answer correctness.
Report: `ai-training/reports/pipeline_checkpoint-875_chat_pg_final.json`.

For cached-model evaluation without Hugging Face access, run from `ai-pipeline/`:

```powershell
.\venv\Scripts\python.exe ..\ai-training\scripts\evaluate_pipeline.py --offline --output ..\ai-training\reports\pipeline_offline_pg.json
```

Pipeline benchmarks force external inference fallback off. The separate direct-model
baseline on all 50 PostgreSQL questions measured **46% EX**, 100% parseable SQL and
100% SELECT-only; this measures generation without pipeline linking/correction.

## Useful commands

| Command (in `backend/`) | Does |
|---|---|
| `npm run migrate:status` | Show applied / pending migrations |
| `npm run make-admin -- someone@example.com` | Promote a user to Admin (e.g. after migrating an old database) |
| `npm run reencrypt` | Re-encrypt stored credentials to the current format |
| `npm run seed:demo` | (Re)create the demo database |

## Status

60% milestone. MongoDB support, the drag-and-drop dashboard builder, Google OAuth,
password reset and deployment are planned after 60%. See [docs/PROGRESS.md](docs/PROGRESS.md).

The [project analysis](docs/PROJECT_ANALYSIS_60.md) maps the code and remaining gates
to the PDF. Use the [offline rehearsal procedure](docs/DEMO_REHEARSAL.md) for the final demo.
