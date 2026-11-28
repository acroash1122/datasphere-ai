# DataSphere AI: project analysis and 60% milestone audit

Reviewed on 16–17 October 2026 against the repository's extracted 26-page
[implementation plan](IMPLEMENTATION_PLAN_60.txt), its API contract, implementation,
tests, evaluation reports, and existing SDD replacement documents. The source PDF is
`../DataSphere AI — 60_ Implementation Plan.pdf`.

The application modules are implemented. Remaining milestone work includes model
quality/comparisons, fresh-clone/browser verification, GPU training and release/document
preparation. A passing test suite does not establish model accuracy or a browser demo.

## Repository structure

```text
datasphere-ai/
  backend/
    src/
      config/        PostgreSQL/Sequelize, roles/permissions, Winston
      models/        ten models and their associations, including history/invitations
      migrations/    ten ordered Umzug migrations
      middleware/    JWT/account lookup, RBAC, ownership, rate limits
      routes/        auth, users, connections, ask/rerun, insights, audit
      controllers/   HTTP validation, workspace-scoped orchestration
      services/      AI HTTP client, crypto, schema cache, pools, executor, audit
      utils/         UUID/email checks, redaction, timeout/error handling
    scripts/         demo database, administrator promotion, re-encryption
    tests/           Jest/Supertest with a real disposable PostgreSQL database
  frontend/
    src/
      pages/         login/register, users, connections/schema, chat, insights, audit
      components/    guards, forms, results grid, charts, validation, shared dialogs
      services/      Axios API adapters
      context/       persisted authentication and role helpers
      lib/           permissions, chart selection, local insights, CSV
      __tests__/     Vitest/Testing Library
  ai-pipeline/
    main.py          FastAPI endpoints, service-key authentication, background loading
    graph.py         LangGraph state, stages, retries, terminal responses
    intent_safety.py explicit write-request rejection before inference
    schema_linker.py deterministic intent/schema matching and FK path planning
    nl2sql_service.py training-compatible prompts, inference, output cleaning
    model_loader.py  cached Qwen/LoRA loading, CPU/GPU selection
    sql_repair.py    aggregate/literal/date repair before AST validation
    validator.py     PostgreSQL/SQLite parsing, safety/schema checks, row limit
    llm_fallback.py  opt-in external fallback, cache and daily call cap
    tests/           pytest with model loading blocked
    output/          ignored local checkpoint artifacts
  ai-training/
    scripts/         dataset preparation, frozen-set checks, evaluation, retraining
    notebooks/       original training and early-stopping Colab kit
    data/processed/  tracked frozen test sets; ignored training/generated datasets
    reports/         measured results, separate from tests with a mocked generator
    tests/           scoring, dataset integrity, retraining kit
  docs/              contract, progress, analysis, demo procedure, SDD replacement kit
  scripts/verify.mjs all four suites plus optional production build
  scripts/smoke-wire.cjs temporary real HTTP service and audit/access verification
  .github/workflows/ci.yml PostgreSQL-backed backend/AI jobs and frontend build
```

The workspace parent also contains the source SDD PDF, planning Word documents, the
original `NL2SQL.ipynb`, a local PostgreSQL test cluster, and virtual environments.
Those local runtime assets are not application modules.

Local configuration was checked without printing secret values: both environment
files exist, the internal service keys agree, the encryption key format is valid and
the adapter is present. The configured application database is separate from the
disposable test database. Its migration status command connected successfully and
reported all ten migrations applied, including chat-history and invitation migrations,
with none pending. No `.env` or model-binary
filenames were found in tracked files or Git history by the checked filename patterns.

## Architecture and data flow

```mermaid
flowchart LR
  UI[React question] --> API[Express: auth, role, workspace]
  API --> Audit[Append-only audit events]
  API --> Schema[Cached schema]
  Schema --> AI[FastAPI internal service]
  AI --> Intent[Write guard and schema linker]
  Intent --> Plan[Foreign-key join planner]
  Plan --> Model[Local Qwen and LoRA]
  Model --> Validate[AST validator]
  Validate -->|FIXABLE, max 3 attempts| Model
  Validate -->|APPROVED SQL and stages| API
  API --> Execute[PostgreSQL read-only transaction]
  Execute --> UI
  UI --> Charts[Chart, table, CSV, local insight]
```

Express owns user database credentials and execution. Python receives schema metadata
and a question, not decrypted connection credentials. The browser submits a question
or stored trace ID; it cannot supply executable SQL. Generated stages return to Express
for audit insertion under a shared trace ID.

The implementation differs from the PDF's reference snippets in established ways:
UUID IDs, `DatabaseConnection`/`database_connections`, `ai-pipeline/`, Umzug migrations,
and `req.dbConnection`. The latter avoids overwriting Node's `req.connection` socket
alias. These decisions are documented in [API_CONTRACT.md](API_CONTRACT.md).

Known limits are concrete: introspection covers the public schema; the validator does
not prove that a question was answered correctly or fully check PostgreSQL GROUP BY
semantics; numeric/bigint values are converted to JavaScript numbers and can lose
precision at large magnitudes. The current TLS config enables encryption with
certificate verification disabled. The 100-concurrent-request objective has not been
established by a load test. These should remain limitations rather than claimed gates.

## Backend and persistence

| Model/table | Responsibility and boundary |
|---|---|
| Role / roles | Administrator, Analyst (ROLE_EDITOR), Viewer; the permission matrix is centralized |
| Workspace / workspaces | Tenant boundary; registration creates a private workspace |
| User / users | bcrypt-12 password, role, status, workspace, lockout counters |
| DatabaseConnection / database_connections | Config-object PostgreSQL settings, encrypted password, SSL, privilege warning, soft deletion |
| SchemaCache / schema_cache | Extracted columns/PK/FK metadata, approximate row counts, SHA-256 schema hash |
| AuditEvent / audit_events | Trace/stage/security records; triggers reject UPDATE, DELETE, TRUNCATE |
| SavedInsight / saved_insights | Approved trace and chart configuration; results are fetched live |
| Conversation / conversations | Owner/workspace-private history, originating connection and database type |
| ConversationTurn / conversation_turns | Ordered questions, versioned neutral responses, bounded snapshots and chart settings |
| UserInvitation / user_invitations | Workspace invitations, hashed single-use tokens, expiry, role assignment and SMTP submission state |

Migrations cover the legacy baseline, workspace backfill, connection fields, schema
hash, audit triggers, saved insights, legacy users, and email normalization. Existing
rows are migrated rather than recreated on application startup.

Authentication uses 60-minute JWTs, but protected requests also read the current user
record so role changes and suspension take effect immediately. Five failed passwords
lock an account for 15 minutes; failure counts are updated atomically. Registration
and administrator-created accounts normalize email addresses.

Connections are scoped to workspace rather than creator, so Editors see connections
created by their Admin. IDs in another workspace return 404. Connection edits are
tested before saving; pool settings are fingerprinted and re-read before execution.
Schema extraction uses PostgreSQL catalogs for keys, including with SELECT-only roles.

The executor uses a per-connection pool, read-only startup settings where supported,
`BEGIN READ ONLY`, a default 30-second statement timeout, one-statement extended
protocol, and `ROLLBACK`. The validator adds `LIMIT 1000`, and the response also caps
rows defensively. SQLSTATE 25006 is SECURITY; timeouts and schema drift are user-facing
errors with suitable refresh guidance. Configurable timeout overrides exist, so the
milestone/demo should retain the 30-second default.

Passwords use versioned AES-256-GCM. Legacy CBC values can be decrypted for migration;
the re-encryption script converts stored values. The audit serializer excludes result
rows and credentials; approved SQL is preserved verbatim because stored approved SQL
is also the source of reruns.

## AI implementation

The default path makes no external inference calls. The linker matches table/column
names, business synonyms and operation/time words; confidence below 0.70 asks for
clarification. The planner finds foreign-key paths by breadth-first search and sends
the relevant schema to the generator. Unconnected tables trigger clarification.

Inference uses the training system/user layout and the tokenizer's chat template.
Only new tokens are decoded. The notebook prompt remains available for comparison.
Post-processing repairs aggregate filters, certain quoted literals and date LIKE
expressions. In the graph, a simple aggregate trend that omits its time bucket can
also gain the planner's date/grain grouping, preserving filters and aggregates. Nested,
unresolved, unsafe and already temporal queries are left alone. SQL is validated again
after repair. Retries include reminders of real tables and date columns.

The validator rejects writes, DDL, data-modifying CTEs, SELECT INTO, stacked statements,
row locks, and prohibited functions. Schema/syntax mistakes are FIXABLE. Only those
retry, with the preceding SQL and validator errors, for at most three local attempts.
BLOCKED is terminal. The optional external fallback remains opt-in after local retries.

CPU inference merges the LoRA adapter once at startup and defaults to bfloat16; GPU
loading uses quantization where supported. `/health` reports model/device/load state.
The Node AI request now has a 180-second default timeout; the browser allows 220 seconds
including execution. Authenticated readiness polling warms a cold model in the
background and disables new questions until ready, while keeping history readable.
Multiple CPU correction attempts can still exceed the generation budget. Timeouts
return a specific 504 message; loading and loading failures return specific 503s.

## Frontend implementation

The frontend is React/Vite/Tailwind with React Router and Recharts. Routes/sidebar
entries follow the same permission matrix as the API. The UI includes connection
create/edit/delete, cloud SSL defaults, write-privilege warnings, schema filtering and
refresh, user administration, query reasoning/validation, saved insights and audit CSV.

Chart selection is ordered: empty, single-row KPI, date+number line, proportional
category+number pie, category+number bar, then table. Manual overrides are limited to
compatible column types. Local templates describe peaks, changes and shares without
an LLM. Result rows paginate 50 at a time and export in full up to the server cap.
Saved insights store a trace/configuration and re-run approved SQL; Viewers may only
rerun pinned traces. Audit viewing/export is Admin-only.

## Persistent history extension (17 October)

The former ChatPage-only message state is now backed by owner/workspace-scoped system
PostgreSQL tables and APIs. The chat sidebar supports new/open/rename/delete and
paginated history. Opening a conversation restores snapshots and chart overrides;
it never invokes inference or executes business queries. Refreshing a pending chat
observes the existing request; abandoned pending records become interrupted after five
minutes and are not automatically executed again.

Each conversation copies its originating connection UUID and `db_type`. Response
version 1 supports native queries plus either tabular columns/array rows or nested
documents. The PostgreSQL generator/executor remains specific to PostgreSQL, and
unsupported engine types are explicitly refused there. MongoDB history can use the
same storage/API/UI format when its future engine exists; no MongoDB engine was added.

Migration `0009-chat-history` was applied additively to the configured application DB.
No history schema was created in a business database. Audit rows still omit results;
saved insight reruns retain their live behavior. Unpinned private traces require owner
access even through rerun/pin APIs, including after deleting the conversation.
See [CHAT_HISTORY.md](CHAT_HISTORY.md) for limits, API shapes and retention details.

## Plan coverage and remaining gates

The subsequent [email invitation extension](EMAIL_INVITATIONS.md) adds the Admin invite,
resend/revoke and public account-activation flow using existing User/JWT/bcrypt/RBAC
patterns. The UI displays ROLE_EDITOR as Analyst without changing stored assignments
or permissions. Pending invites create no user until acceptance. Migration 0010 is
additive and application-DB-only. SMTP configuration and provider/inbox delivery
verification remain manual; no live emails were sent during implementation.

| Phase | Implementation found | Evidence still needed |
|---|---|---|
| 0: setup | Git ignore rules, pinned requirements, health/CPU path, demo seed | Fresh clone on a second machine; adapter distribution link; remote push |
| 1: access/connections | Workspaces, RBAC, ownership, config objects/SSL, refresh/edit/delete | Browser walkthrough with actual Admin/Editor/Viewer accounts |
| 2: model | Chat prompt, frozen 1,034 Spider and 50 PostgreSQL cases, local linker/planner, evaluation and Colab kit | checkpoint-200 artifact/comparison; full Spider model evaluation; approved retraining run and new best-checkpoint evaluation |
| 3: validation | Destructive-set tests, AST/schema checks, bounded corrections, write-request guard; full-set 4/4 recovery passes the 80% gate | Semantic and database type errors still need model improvements; approval is separate from correct results |
| 4: audit | Append-only table, complete generated-stage traces, security events, audit UI | Live browser trace with the real model; execution cannot start if QUESTION logging fails |
| 5: execution | Read-only pools/transactions/timeouts, approved-trace execution, grid/CSV | Fresh-clone real-model path; sub-10-second GPU latency requires GPU evidence |
| 6: visualization | Five result views, overrides, template insights, pin/view, audit CSV | All three exact demo prompts must produce the correct SQL/chart with the real model |
| 7: evidence | CI workflow, SDD replacement kit, root verification command, demo procedure | Hosted green CI, final SDD integration/figures, two timed offline rehearsals |

GGUF/llama.cpp (2.5) is optional. MongoDB, drag-and-drop dashboards, OAuth, password
reset, anomaly detection, session revocation and deployment are deliberately post-60%.

The direct checkpoint-875 report measures **46% EX, 100% parseable SQL, 100% SELECT-only,
and 35.756 seconds mean generation latency** on 50 questions. The final full pipeline
run (17 October Karachi / 16 October UTC) measures **74% EX (37/50), 100% approved,
4/4 FIXABLE recovered within three attempts, zero external inference calls, and
41.43 s mean latency** using cached model files. It passes the recovery gate. Three
approved queries fail PostgreSQL execution (pg_023/pg_034: GROUP BY, pg_040: invalid
GENERATE_SERIES arguments); ten more return answers different from gold. The monthly
revenue repair is correct. Earlier literal repairs alone scored 72% EX/98% approval.
These are distinct experiments; gold-as-pred and mocked tests do not measure model
accuracy. All reports are in [the reports directory](../ai-training/reports).

The original `valid.jsonl` equals Spider dev. Its old validation curve therefore used
the test set and cannot substantiate leak-free checkpoint selection or early stopping.
The retraining kit prepares a new training-derived validation split; a prepared kit is
not evidence that retraining ran. PostgreSQL test questions were kept separate.

`checkpoint-200` originated in the original `NL2SQL.ipynb` training run, whose output
directory was `/content/drive/MyDrive/datasphere-models/text2sql-full-output`, with
`save_steps=200` and `save_total_limit=2`. It was the adapter saved at step 200; retained
trainer history records evaluation loss 1.10536 at that step. Look in that Google Drive
folder or its backups. Checkpoint rotation may have deleted it, and the step-875
adapter cannot recreate the earlier weights. No separate model download is implied.

The final local verification passed **922 tests**: backend 368, AI service 353,
evaluation/training 68, frontend 133. The production frontend build passed. These
counts include locally available raw datasets and generated training files; CI may
skip artifact-dependent checks, which must be disclosed rather than counted as passes.

## Changes made during this review

- Preserved the substantial pre-existing working-tree changes and local secrets.
- Updated exact ownership-response assertions for the existing `/api/ask` error contract.
- Added explicit write-request rejection before model generation, with a SECURITY audit
  path and regression coverage for analytical phrases that mention deleted records.
- Refused to start inference when the QUESTION audit insert fails.
- Added root `npm test` / `npm run verify`, a machine-readable verification report,
  CI push coverage for every branch, and notebook/plot test dependencies.
- Verified seven actual Express→FastAPI→audit/access checks with `npm run smoke:wire`,
  including a live SECURITY trace and clarification with no model loaded. This is
  separate from model generation/execution and from a browser rehearsal.
- Forced pipeline benchmarks to disable external inference fallback and added cached
  model operation through `--offline`.
- Reconciled stale progress, evaluation and SDD test documentation with measured evidence.
- Corrected Windows setup/run commands to use `npm.cmd` and direct venv interpreters,
  avoiding the PowerShell script-policy failures observed during verification.
- Completed SDD coverage for logout/back navigation and missing-schema errors, and added
  accessible password visibility controls on login/register with their required tests.

## Running the checks

Install backend/frontend dependencies, the pinned AI test requirements, and the seeded
demo/test PostgreSQL databases. From the repository root:

```powershell
npm.cmd run verify
```

This runs all four suites and the frontend production build, reports every failed
suite, writes `artifacts/verification.json`, and exits nonzero on failure. `npm.cmd test`
omits only the build. For another interpreter, set `DATASPHERE_TEST_PYTHON` to its path.
On Unix use `npm` and `ai-pipeline/venv/bin/python`. The Windows Store Python launcher
requires execution outside this assistant's sandbox; that restriction is not an
application failure.

Backend tests rebuild only the configured test database, whose name must include
`test`; Python evaluation uses read-only demo transactions. Raw Spider databases and
generated training files are intentionally not tracked, so related tests can skip on a
fresh clone. Read the pytest skip summary before claiming complete coverage.

`npm.cmd run smoke:wire` creates isolated fixtures in the test database and a temporary
FastAPI process on a loopback port, then tears that process down. All seven checks
passed against the real services, including the shared trace ID and SECURITY severity.
It never loads model weights and is not a substitute for the real-model benchmarks.

For the human demo and missing evidence use [DEMO_REHEARSAL.md](DEMO_REHEARSAL.md).
