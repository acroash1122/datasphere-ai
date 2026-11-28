# Persistent conversation history

Conversations and turns live exclusively in the application PostgreSQL database,
through the existing Sequelize connection and Umzug migration `0009-chat-history`.
No history tables or collections are created in a connected business database.
Run `npm.cmd run migrate` from `backend/` before starting an already-running backend
with this version; normal server startup also applies pending migrations.

## Ownership and lifecycle

Admin and Editor use the existing `query:ask` permission. Every history operation
requires both the authenticated owner and current workspace. Admin status does not
override conversation ownership. Viewer access remains through explicitly pinned
workspace insights. Suspended users and role changes use the existing live user lookup.

A conversation is fixed to one connection UUID and its originating `db_type`
(`postgresql`, or `mongodb` for a future engine). Both come from the server's connection
record; request-supplied owners, workspaces and database types are ignored. Changing
connections starts a new conversation. Removing a connection leaves snapshots readable
but disables new questions. Deleting a user cascades their conversations/turns; deleting
a conversation deletes its turns, but leaves append-only audit records and saved insights.

Unpinned conversation traces are also owner-protected on rerun and pin endpoints,
using ownership markers in the QUESTION audit event. Markers survive history deletion.
An owner pin explicitly shares that query through the existing Saved Insights feature.
Admin audit access remains workspace-wide and is not a private-history API.

## API

All routes use the shared authenticated `/api` Axios/Express patterns.

| Method/path | Purpose |
|---|---|
| GET `/conversations?page=1&limit=30` | Owner's summaries, newest updated first |
| POST `/conversations` `{connection_id}` | Create, deriving connection type and owner |
| GET `/conversations/:id?page=1&limit=30` | Metadata, ordered paginated turns, total, pending turn and connection availability |
| PATCH `/conversations/:id` `{title}` | Rename, 1–255 characters |
| DELETE `/conversations/:id` | Delete history; 409 while a turn is running |
| PATCH `/conversations/:id/turns/:turnId` `{chart_config}` | Save a tabular chart choice only |

List/detail pagination accepts 1–100 items. Unknown/foreign conversation or turn IDs
return 404, unauthenticated requests 401, disallowed roles 403 and malformed input 422.
Detail reads do not invoke the AI service, executor or business database.

`POST /api/ask` additionally accepts `conversation_id` and `client_request_id` (UUID).
Existing requests without either field retain their original non-history behavior.
History requests persist a pending question before inference, then the server-produced
terminal response before returning `history_saved: true`, `conversation_id`, `turn_id`.
The request ID is unique within its conversation. Replaying it returns the stored
response without generating/executing again; a still-pending replay returns 202.
Using it for a different question, or another in-flight question in the conversation,
returns 409. No client-supplied query/result is used for persistence or execution.

An answer-storage failure returns 503 with `history_saved: false` and preserves any
available answer in the response. It must not be silently retried as a new query.
No database transaction is held during model inference/execution. Pending records
older than five minutes become INTERRUPTED on read/next submission; no automatic
execution/recovery occurs. This is observation of synchronous requests, not a durable
job queue. The UI polls pending history every three seconds while that chat is open.

## Database-neutral response version 1

```json
{
  "version": 1,
  "status": "EXECUTED",
  "question": "Revenue by region",
  "message": "Returned results",
  "query": {"language": "sql", "value": "SELECT ..."},
  "analysis": {"intent": {}, "plan": {}, "validation": {}, "attempts": [], "reasoning_trace": []},
  "result": {"kind": "table", "columns": [{"name": "revenue", "kind": "number"}], "rows": [[12]], "row_count": 1, "duration_ms": 10, "truncated": false, "snapshot_truncated": false},
  "execution": {"connection_id": "uuid", "database_type": "postgresql", "schema_hash": "hash", "completed_at": "ISO timestamp"},
  "trace": {"trace_id": "uuid", "source_trace_id": null},
  "clarify_message": null,
  "suggest_refresh": false
}
```

For MongoDB, query language is `mongodb`, query value may be a structured collection
and pipeline object, and the result is `{kind: 'documents', documents: [...], ...}`.
Nested documents are preserved; future BSON values should use Extended JSON at the
driver boundary. No conversion into SQL or table columns is required. The same routes,
models and conversation UI serve both formats. Document results render as documents;
SQL tables retain the existing chart/grid/CSV renderer. A future engine can optionally
produce a separate tabular projection for charting without discarding native documents.

The current `/ask` and rerun engines explicitly accept only `postgresql`. Adding MongoDB
requires a database-specific generator, validator, executor and result serializer at
that boundary; none is implemented by this feature. History persistence does not give
the model multi-turn context: each question is still generated independently.

## Snapshots and retention

Snapshots keep at most 1,000 rows/documents and 1 MiB of UTF-8 JSON, within a 2 MiB
total envelope. Oversized items are omitted whole and `snapshot_truncated` is set;
the original result count is retained. No silent replacement of old answers with
fresh results occurs. Chart configuration is stored separately and validated against
saved column indices. Local insight text is regenerated from stored data/configuration.

Unlike audit events and saved insights, history intentionally stores business results.
History stays until the owner deletes it or their account is deleted; there is no
automatic retention scheduler or per-user storage quota in this version. Backups also
contain these snapshots. Do not log snapshot payloads or credentials. Existing audit
redaction continues excluding result rows. Old transient chats cannot be restored
exactly from audit events because their result rows were never saved.

## Verification

Backend coverage: real disposable system PostgreSQL, owner/workspace isolation,
request deduplication/concurrency, outcomes, interrupted requests, snapshot limits,
document-shaped round trips, chart changes, deletion and trace-sharing boundaries.
Frontend coverage: restored charts and documents, remounts, sidebar actions, missing
connections and errors, alongside existing chat/pin/role/navigation tests.
Backend tests rebuild only their configured throwaway database; never run them with
the application database as a test target.
