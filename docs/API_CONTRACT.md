# DataSphere AI — 60% API & Data Contract

This is the single source of truth that the Node backend, the React frontend and the
FastAPI AI service build against. It adapts the 60% Implementation Plan to the real
codebase. If you change a shape here, change every consumer.

## 0. Adaptations from the plan (verified against the code)

| Plan says | Real code | Decision |
|---|---|---|
| `DbConnection` / `db_connections`, INT ids | `DatabaseConnection` / `database_connections`, **UUID** ids | Keep real names. All new FKs are UUID. |
| Migrations | Code used `sequelize.sync()` | Add **Umzug** migrations (`backend/src/migrations/`, `npm run migrate`). Startup runs pending migrations instead of `sync()`. Baseline migration is idempotent so the existing DB survives. |
| `ai-service/` | `ai-pipeline/` | Keep `ai-pipeline/`. Tests in `ai-pipeline/tests/`. |
| `req.params.connectionId` | routes used `:id` | Use `:connectionId` everywhere. |
| Self-registration | First user → Admin, others → Viewer (single global pool) | **Self-registration creates a new workspace; the registrant is its Admin.** Admins add Editors/Viewers via the Users page. Existing rows are backfilled into one `Default Workspace`. |
| Refresh permission | not specified | Admin + Editor (Editors see "Schema may have changed → Refresh"). |

## 1. Role matrix (fixed decision — enforce via `requirePermission()`)

| Permission key | Admin | Editor | Viewer |
|---|---|---|---|
| `users:manage` | ✔ | | |
| `connections:manage` (create/edit/delete) | ✔ | | |
| `connections:view` (list + schema) | ✔ | ✔ | ✔ |
| `schema:refresh` | ✔ | ✔ | |
| `query:ask` (ask, rerun from chat) | ✔ | ✔ | |
| `insights:pin` | ✔ | ✔ | |
| `insights:view` (incl. rerun of a pinned insight) | ✔ | ✔ | ✔ |
| `audit:view` | ✔ | | |

Role names stay `ROLE_ADMIN`, `ROLE_EDITOR`, `ROLE_VIEWER`.
Display names are Administrator, **Analyst** (`ROLE_EDITOR`), and Viewer. Labels are
presentation only; permissions, role assignments and JWT identifiers are unchanged.

## 2. System DB tables (new / changed)

- `workspaces (id UUID PK, name VARCHAR(255) NOT NULL, created_at TIMESTAMPTZ)`
- `users.workspace_id UUID NOT NULL REFERENCES workspaces(id)` (backfilled). The unused `organization_id` column may stay.
- `database_connections`: add `workspace_id UUID NOT NULL`, `ssl BOOLEAN DEFAULT false`,
  `privilege_warning TEXT NULL`, `deleted_at TIMESTAMPTZ NULL` (soft delete), `updated_at`.
  `encrypted_uri` becomes nullable and is no longer written (config objects only).
- `schema_cache`: add `schema_hash CHAR(64)`.
- `audit_events` (append-only, triggers forbid UPDATE/DELETE/TRUNCATE):
  `id BIGSERIAL, trace_id UUID NOT NULL, workspace_id UUID NOT NULL, user_id UUID NULL, connection_id UUID NULL, event_type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'INFO' CHECK IN ('INFO','WARN','SECURITY','ERROR'), payload JSONB NOT NULL DEFAULT '{}', latency_ms INT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
  Indexes on `(workspace_id, created_at DESC)` and `(trace_id)`. Payload never contains row data, passwords, URIs or JWTs.
- `saved_insights (id UUID PK, workspace_id UUID NOT NULL, created_by UUID NOT NULL, connection_id UUID NOT NULL, title VARCHAR(255) NOT NULL, trace_id UUID NOT NULL, question TEXT, chart_config JSONB NOT NULL, created_at)`. Never stores result rows.

### Event types
`QUESTION, INTENT, PLAN, GENERATED, VALIDATED, CORRECTED, BLOCKED, CLARIFY, PIPELINE_FAILED, EXECUTED, EXEC_FAILED, RERUN, LOGIN_SUCCESS, LOGIN_FAILED, LOCKOUT, ROLE_CHANGED, USER_CREATED, USER_DELETED, USER_STATUS_CHANGED, CONNECTION_CREATED, CONNECTION_UPDATED, CONNECTION_DELETED, SCHEMA_REFRESHED, INSIGHT_SAVED, INSIGHT_DELETED, WORKSPACE_CREATED`.

Severity: `BLOCKED`, `LOGIN_FAILED`, `LOCKOUT`, `ROLE_CHANGED`, `CONNECTION_*`, `USER_DELETED`, an `EXEC_FAILED` with SQLSTATE `25006` → `SECURITY`. Timeouts / schema errors → `WARN`. Pipeline crash → `ERROR`.

A `VALIDATED` event's payload is `{ status, sql, errors, trace, attempt }`. **Rerun reads the approved SQL only from a `VALIDATED` event with `payload.status = 'APPROVED'` in the caller's workspace.**

## 3. Node REST API (all JSON; errors are `{ "error": "message" }`)

`/api/ask` errors also mirror `error` into `message` so chat cards can display failures
from authentication, ownership, validation and service middleware consistently.

### Auth
- `POST /api/auth/register` `{name,email,password}` → `201 {token, user}`. Creates workspace `"<name>'s Workspace"`, user = Admin.
- `POST /api/auth/login` `{email,password}` → `200 {token, user}`.
- `user` = `{id, name, email, role, workspace_id, workspace_name}`. JWT payload: `{user_id, email, role, workspace_id}`, 60 min.
- `GET /api/auth/user-count` is **removed** (information leak).

### Users (`users:manage`, workspace-scoped)
Unchanged shapes; every query filters `workspace_id = req.user.workspaceId`; created users join the admin's workspace. Cannot remove/demote the last Admin of a workspace.

### Email invitations

See [EMAIL_INVITATIONS.md](EMAIL_INVITATIONS.md) for migration 0010, SMTP setup,
lifecycle/security and exact API shapes. Admin-only `/api/invitations` lists/creates
workspace invitations and `/:id/resend` / `/:id/revoke` manage them. Public POST
`/api/auth/invitations/inspect` and `/accept` validate/consume a token from a request
body. Acceptance creates the existing User in the stored workspace/role and returns
the normal JWT/user session. No account exists before acceptance. Email status SENT
means SMTP acceptance, not inbox delivery. Only token hashes are persisted.

### Connections
- `GET /api/connections` (`connections:view`) → `{connections:[{id, connection_name, db_type, host, port, database_name, db_username, ssl, status, privilege_warning, last_synced_at, created_at}]}` (never passwords).
- `POST /api/connections` (`connections:manage`) `{connection_name, host, port, database_name, db_username, db_password, ssl?}` → `201 {connection, schema_table_count, privilege_warning}`. Tests with a pg **config object** (no URI string). `privilege_warning` is a string when the role can INSERT/UPDATE/DELETE on any table in the DB, else `null`.
- `PUT /api/connections/:connectionId` (`connections:manage`) same body, `db_password` optional (keep old if omitted). Re-tests **before** saving; evicts the pool.
- `DELETE /api/connections/:connectionId` (`connections:manage`) → soft delete, evicts the pool → `{message}`.
- `GET /api/connections/:connectionId/schema` (`connections:view`) → `{schema, last_synced_at, schema_hash}`.
- `POST /api/connections/:connectionId/refresh` (`schema:refresh`) → `{changed, message, last_synced_at, schema_table_count}`; `message` is `"No changes"` when the SHA-256 hash matches.
- Every `:connectionId` route uses `loadConnection` → `404 {error:'Connection not found'}` across workspaces or when soft-deleted.

### Ask / execute
- An explicit write request can return `BLOCKED` before SQL generation, with `sql: null`,
  no attempts, and `INTENT`/`BLOCKED` stages. Analytical references to deleted records
  remain valid input. SQL generated for every other request still needs AST validation.
- If the initial QUESTION audit insert fails, `/api/ask` returns `503`, `status: ERROR`,
  a trace ID and an explanatory message; neither inference nor execution starts.
- `POST /api/ask` (`query:ask`) `{question, connection_id}` → `200`:
```json
{
  "trace_id": "uuid",
  "status": "EXECUTED | CLARIFY | BLOCKED | FAILED | EXEC_FAILED | ERROR",
  "question": "monthly revenue in 2025",
  "intent": { "intent": "TREND", "confidence": 0.9, "target_table": "orders", "operations": ["SUM"], "group_by": ["month"], "links": {}, "ambiguous": {} },
  "plan": { "tables": ["orders"], "joins": [], "plan_steps": ["..."] },
  "sql": "SELECT ... LIMIT 1000",
  "validation": { "status": "APPROVED | FIXABLE | BLOCKED", "errors": [], "trace": ["read-only check passed", "..."] },
  "attempts": [ { "attempt": 1, "sql": "...", "status": "FIXABLE", "errors": ["..."] } ],
  "reasoning_trace": ["..."],
  "clarify_message": null,
  "message": "human readable summary or error",
  "result": { "columns": [{"name":"month","kind":"date"},{"name":"revenue","kind":"number"}], "rows": [["2025-01-01T00:00:00.000Z", 1234.5]], "rowCount": 12, "truncated": false, "durationMs": 41 }
}
```
  `result` is present only when `status = EXECUTED`. Rows are **arrays** (column order = `columns`). Column `kind ∈ number | date | boolean | text`.
  Error mapping on execution: `57014` → `"Query took over 30 s, try a narrower question"` (WARN); `25006` → `"Blocked for safety"` (SECURITY); `42P01`/`42703` → `"Schema may have changed — refresh the schema"` (WARN, response also has `"suggest_refresh": true`).
- `POST /api/queries/:traceId/rerun` (`insights:view`) → `{trace_id (new), source_trace_id, sql, result}`. The body is ignored — **the server never executes SQL sent by the client.** 404 if no approved VALIDATED event exists for that trace in the workspace.
- Old `POST /api/query/run` is removed.

### Saved insights
- `GET /api/insights` (`insights:view`) → `{insights:[{id, title, trace_id, connection_id, question, chart_config, created_by, created_by_name, created_at}]}`
- `GET /api/insights/:insightId` (`insights:view`) → `{insight}`
- `POST /api/insights` (`insights:pin`) `{title, trace_id, chart_config}` → `201 {insight}`; trace must have an approved VALIDATED event in the workspace.
- `DELETE /api/insights/:insightId` (`insights:pin`; Editors only their own, Admin any) → `{message}`.
- `chart_config` = `{ type: 'kpi'|'line'|'bar'|'pie'|'table', x?, y?, label?, value?, values? }` (indices into `columns`, exactly what `recommendChart` returns, possibly overridden by the user).

### Audit (`audit:view`)
- `GET /api/audit?event_type=&severity=&user_id=&from=&to=&trace_id=&page=1&limit=50` → `{events:[{id, trace_id, event_type, severity, user_id, user_name, connection_id, payload, latency_ms, created_at}], total, page, limit}`
- `GET /api/audit/trace/:traceId` → `{events}` ordered by `id ASC`.
- `GET /api/audit/export.csv?...same filters` → `text/csv` attachment.

### Persistent conversations

See [CHAT_HISTORY.md](CHAT_HISTORY.md) for the conversation API, two new system tables,
owner/workspace authorization and versioned database-neutral response format.
`POST /api/ask` optionally accepts `conversation_id` and `client_request_id` (UUID),
returning `conversation_id`, `turn_id`, `history_saved` for persisted turns. The frontend
uses these fields for every new chat. Connection `db_type` is copied server-side;
query execution currently accepts PostgreSQL only. Opening history never reruns queries.
Unpinned conversation-linked traces require ownership for rerun/pinning; explicit
saved insights retain workspace sharing. Existing non-conversation traces retain their
original workspace access. Audit payloads still never contain result rows.

## 4. FastAPI AI service

- `GET /health` → `{status:'ok', model_loaded, device:'cuda'|'cpu', llm_fallback:'off'|'on', model_backend}`
- `POST /pipeline/run`, headers `x-service-key`, `X-Trace-Id`; body `{user_prompt, schema_json, connection_id, synonyms?: {"revenue":"orders.total"}}` → 
```json
{
  "status": "APPROVED | CLARIFY | BLOCKED | FAILED | ERROR",
  "trace_id": "echo of X-Trace-Id",
  "intent": {...}, "plan": {...},
  "sql_query": "approved SQL (with LIMIT) or last attempted SQL",
  "validation": {"status": "...", "errors": [], "trace": []},
  "attempts": [{"attempt":1, "sql":"...", "status":"FIXABLE", "errors":[], "latency_ms": 1200}],
  "reasoning_trace": ["..."],
  "stages": [{"stage":"INTENT|PLAN|GENERATED|VALIDATED|CORRECTED|BLOCKED", "latency_ms": 12, "payload": {}}],
  "clarify_message": null, "error": null,
  "external_calls": 0,
  "timings": {"total_ms": 0}
}
```
- `schema_json` is the cached backend shape: `{tables:[{name, columns:[{name,type,nullable,is_primary_key,is_foreign_key,references_table,references_column}]}]}`.
- Default pipeline makes **zero** external calls: schema linker (intent) → FK join planner → Qwen (chat template) → sqlglot validator → corrector loop (max 3 attempts total). `LLM_FALLBACK=on` enables an optional external LLM only after 3 failed local attempts (cached, capped by `LLM_DAILY_CAP`, counted in `external_calls`).
- Node ↔ FastAPI generation timeout: **180 s** by default (`AI_TIMEOUT_MS=180000`).
  Browser ask timeout: **220 s**, allowing the 30 s execution budget and backstop.
- `GET /ready` requires `x-service-key`, starts one background warmup if needed,
  and returns `{state:'ready'|'loading'|'error', model_loaded, device}` (200 when
  ready; 503 otherwise). Failed loading requires an AI service restart after fixing
  its cause. `/health` remains the liveness/diagnostic endpoint.
- `GET /api/ai/status` requires authentication and `query:ask`; it proxies safe
  readiness fields and messages, never the internal key or raw loading exceptions.
  The chat checks every 5 s and disables new questions until ready. Saved history
  remains readable. Lazy loading (`MODEL_PRELOAD=false`) is warmed through `/ready`.
- A pipeline call during active background loading returns 503 `MODEL_LOADING`;
  failed loading returns 503 `MODEL_ERROR`. Node maps these to clear messages and
  preserves the failed turn. Generation timeout returns 504; network failure remains
  502. These paths never execute a business query.

## 5. Demo database (`datasphere_demo`)

```
customers   (id SERIAL PK, name TEXT, email TEXT, city TEXT, region TEXT, created_at TIMESTAMPTZ)
products    (id SERIAL PK, name TEXT, category TEXT, price NUMERIC(10,2))
orders      (id SERIAL PK, customer_id INT FK→customers.id, order_date DATE, status TEXT, total NUMERIC(12,2))
order_items (id SERIAL PK, order_id INT FK→orders.id, product_id INT FK→products.id, quantity INT, unit_price NUMERIC(10,2))
```
~5k rows total, dates spanning 2024-01-01 .. 2025-12-31, regions `North/South/East/West`, statuses `completed/pending/cancelled/shipped`. Read-only role `datasphere_ro` with `SELECT` only. Seed: `backend/scripts/demo-db/seed.sql` + `npm run seed:demo`.
