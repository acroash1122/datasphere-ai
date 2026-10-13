/**
 * 0005 — audit_events: the append-only M9 audit trail (plan Phase 4 / 4.1).
 *
 * One row per pipeline stage / security event, all rows of one question share
 * a trace_id. Nothing ever needs an UPDATE, so the database forbids it:
 * row-level BEFORE UPDATE OR DELETE and statement-level BEFORE TRUNCATE
 * triggers raise 'audit_events is append-only'.
 *
 * Foreign keys:
 *  - workspace_id → workspaces ON DELETE RESTRICT (workspaces are never deleted
 *    by the app; RESTRICT never needs to touch an audit row).
 *  - user_id and connection_id have NO foreign key, on purpose. Admins can
 *    delete users, and ON DELETE SET NULL / CASCADE would have to UPDATE or
 *    DELETE audit rows — which the immutability trigger forbids, so deleting
 *    any user who ever logged in would fail. The UUIDs are stored as plain
 *    values; the audit API LEFT JOINs users for the name (null once deleted).
 *    (Connections are soft-deleted, but get the same treatment for symmetry.)
 */
const UP = `
CREATE TABLE IF NOT EXISTS "audit_events" (
  "id"            BIGSERIAL PRIMARY KEY,
  "trace_id"      UUID NOT NULL,
  "workspace_id"  UUID NOT NULL REFERENCES "workspaces" ("id") ON UPDATE RESTRICT ON DELETE RESTRICT,
  "user_id"       UUID,
  "connection_id" UUID,
  "event_type"    TEXT NOT NULL,
  "severity"      TEXT NOT NULL DEFAULT 'INFO'
                  CHECK ("severity" IN ('INFO', 'WARN', 'SECURITY', 'ERROR')),
  "payload"       JSONB NOT NULL DEFAULT '{}'::jsonb,
  "latency_ms"    INT,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "audit_events_workspace_created_idx"
  ON "audit_events" ("workspace_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "audit_events_trace_idx"
  ON "audit_events" ("trace_id");

CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "audit_no_update_delete" ON "audit_events";
CREATE TRIGGER "audit_no_update_delete" BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();

DROP TRIGGER IF EXISTS "audit_no_truncate" ON "audit_events";
CREATE TRIGGER "audit_no_truncate" BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_immutable();
`;

// DROP TABLE does not fire DELETE/TRUNCATE triggers, so down() works.
const DOWN = `
DROP TABLE IF EXISTS "audit_events";
DROP FUNCTION IF EXISTS audit_events_immutable();
`;

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
