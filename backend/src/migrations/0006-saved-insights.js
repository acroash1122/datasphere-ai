/**
 * 0006 — saved_insights (plan Phase 6 / 6.4, UC-7.5).
 *
 * A pinned chart = a reference to an approved query (trace_id) + chart
 * settings. It NEVER stores result rows: opening an insight re-runs the
 * approved SQL through POST /api/queries/:traceId/rerun.
 *
 *  - workspace_id  → workspaces ON DELETE RESTRICT
 *  - connection_id → database_connections ON DELETE RESTRICT (connections are
 *    soft-deleted, so the row stays; the insight then 404s on rerun)
 *  - created_by    → users ON DELETE SET NULL, and therefore nullable (the
 *    contract says NOT NULL): an Editor leaving the workspace must not take the
 *    charts the Viewers rely on with them, and must not block the user delete.
 *    Same rule as database_connections.created_by (migration 0003).
 */
const UP = `
CREATE TABLE IF NOT EXISTS "saved_insights" (
  "id"            UUID PRIMARY KEY,
  "workspace_id"  UUID NOT NULL REFERENCES "workspaces" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "created_by"    UUID REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  "connection_id" UUID NOT NULL REFERENCES "database_connections" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "title"         VARCHAR(255) NOT NULL,
  "trace_id"      UUID NOT NULL,
  "question"      TEXT,
  "chart_config"  JSONB NOT NULL,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "saved_insights_workspace_created_idx"
  ON "saved_insights" ("workspace_id", "created_at" DESC);
`;

const DOWN = 'DROP TABLE IF EXISTS "saved_insights";';

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
