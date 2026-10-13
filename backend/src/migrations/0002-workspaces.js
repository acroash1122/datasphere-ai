/**
 * 0002 — Workspaces (plan 1.1).
 *
 * Creates `workspaces`, adds workspace_id to users and database_connections,
 * backfills every existing row into one 'Default Workspace', then makes the
 * column NOT NULL with a FK and an index.
 */
const UP = `
CREATE TABLE IF NOT EXISTS "workspaces" (
  "id"         UUID PRIMARY KEY,
  "name"       VARCHAR(255) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE "users"                ADD COLUMN IF NOT EXISTS "workspace_id" UUID;
ALTER TABLE "database_connections" ADD COLUMN IF NOT EXISTS "workspace_id" UUID;

-- Backfill: everything that exists today belongs to one default workspace.
DO $$
DECLARE ws UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM "users" WHERE "workspace_id" IS NULL)
     OR EXISTS (SELECT 1 FROM "database_connections" WHERE "workspace_id" IS NULL) THEN
    INSERT INTO "workspaces" ("id", "name", "created_at")
    VALUES (gen_random_uuid(), 'Default Workspace', now())
    RETURNING "id" INTO ws;
    UPDATE "users"                SET "workspace_id" = ws WHERE "workspace_id" IS NULL;
    UPDATE "database_connections" SET "workspace_id" = ws WHERE "workspace_id" IS NULL;
  END IF;
END $$;

ALTER TABLE "users" ALTER COLUMN "workspace_id" SET NOT NULL;
ALTER TABLE "users" ADD CONSTRAINT "users_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("id") ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS "users_workspace_id_idx" ON "users" ("workspace_id");

ALTER TABLE "database_connections" ALTER COLUMN "workspace_id" SET NOT NULL;
ALTER TABLE "database_connections" ADD CONSTRAINT "database_connections_workspace_id_fkey"
  FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("id") ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS "database_connections_workspace_id_idx" ON "database_connections" ("workspace_id");
`;

// Dropping the columns also drops their FK constraints and indexes.
const DOWN = `
ALTER TABLE "database_connections" DROP COLUMN IF EXISTS "workspace_id";
ALTER TABLE "users"                DROP COLUMN IF EXISTS "workspace_id";
DROP TABLE IF EXISTS "workspaces";
`;

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
