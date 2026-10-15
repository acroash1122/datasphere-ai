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
npm ci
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
.\venv\Scripts\Activate.ps1
pip install torch==2.11.0 --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements.txt
Copy-Item .env.example .env        # set API_SECRET_KEY = backend's AI_SERVICE_SECRET
```
Details, GPU install and settings: [ai-pipeline/README.md](ai-pipeline/README.md).

**4. Frontend**
```powershell
cd frontend
npm ci
```

**5. Demo database (optional, recommended).** A seeded store database
(customers, products, orders, order_items; ~5k rows) plus a SELECT-only login `datasphere_ro`:
```powershell
cd backend
$env:DEMO_DB_PORT = "5432"; $env:DEMO_DB_ADMIN_PASS = "<your postgres password>"
npm run seed:demo
```
See [backend/scripts/demo-db/README.md](backend/scripts/demo-db/README.md).

## Run (three terminals)

```powershell
cd ai-pipeline; .\venv\Scripts\Activate.ps1; uvicorn main:app --port 8000   # 1–2 min to load the model
cd backend;  npm run dev
cd frontend; npm run dev
```
Open http://localhost:5173. `http://localhost:8000/health` shows `"model_loaded": true` when the AI is ready.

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

```powershell
cd backend;   npm test                                                # Jest + Supertest (needs PostgreSQL; see backend/.env.example TEST_DB_*)
cd frontend;  npm test                                                # Vitest
cd ai-pipeline; .\venv\Scripts\python.exe -m pytest tests -q          # pytest (never loads the model)
cd ai-training; ..\ai-pipeline\venv\Scripts\python.exe -m pytest tests -q
```

## Evaluation

```powershell
cd ai-training\scripts
..\..\ai-pipeline\venv\Scripts\python.exe evaluate_pipeline.py      # 50 questions through the full pipeline
..\..\ai-pipeline\venv\Scripts\python.exe evaluate_model.py --dataset pg
```
Latest result (checkpoint-875, CPU): **68% execution accuracy end-to-end**, 94% approved by the
validator, 0 external API calls. Reports are in `ai-training/reports/`.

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
