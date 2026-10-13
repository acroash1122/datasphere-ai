/**
 * 0003 — Connection robustness + M2 completion (plan 1.4 / 1.5).
 *
 *  - ssl               BOOLEAN NOT NULL DEFAULT false
 *  - privilege_warning TEXT (set when the DB role can INSERT/UPDATE/DELETE)
 *  - deleted_at        TIMESTAMPTZ (soft delete)
 *  - updated_at        TIMESTAMPTZ
 *  - encrypted_uri     DROP NOT NULL (no longer written — config objects only)
 *  - created_by        DROP NOT NULL + ON DELETE SET NULL, so an Admin can delete
 *                      a user who once created a connection (connections belong
 *                      to the workspace, not to their creator).
 */

// Drop every FK on database_connections.created_by, whatever sync() named it.
const DROP_CREATED_BY_FKS = `
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
    WHERE con.conrelid = 'database_connections'::regclass
      AND con.contype  = 'f'
      AND att.attname  = 'created_by'
  LOOP
    EXECUTE format('ALTER TABLE "database_connections" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
`;

const UP = `
ALTER TABLE "database_connections"
  ADD COLUMN IF NOT EXISTS "ssl"               BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "privilege_warning" TEXT,
  ADD COLUMN IF NOT EXISTS "deleted_at"        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT now(),
  ALTER COLUMN "encrypted_uri" DROP NOT NULL,
  ALTER COLUMN "created_by"    DROP NOT NULL;

${DROP_CREATED_BY_FKS}
ALTER TABLE "database_connections" ADD CONSTRAINT "database_connections_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "database_connections_live_idx"
  ON "database_connections" ("workspace_id") WHERE "deleted_at" IS NULL;
`;

// Reverting removes soft-deleted connections for good (the old schema has no
// way to hide them), re-assigns orphaned connections to the workspace's oldest
// user, and fills encrypted_uri with '' where it was never written.
const DOWN = `
DELETE FROM "schema_cache" WHERE "connection_id" IN
  (SELECT "id" FROM "database_connections" WHERE "deleted_at" IS NOT NULL);
DELETE FROM "database_connections" WHERE "deleted_at" IS NOT NULL;

UPDATE "database_connections" dc SET "created_by" = (
  SELECT u."id" FROM "users" u WHERE u."workspace_id" = dc."workspace_id"
  ORDER BY u."created_at" LIMIT 1
) WHERE "created_by" IS NULL;
DELETE FROM "schema_cache" WHERE "connection_id" IN
  (SELECT "id" FROM "database_connections" WHERE "created_by" IS NULL);
DELETE FROM "database_connections" WHERE "created_by" IS NULL;

${DROP_CREATED_BY_FKS}
ALTER TABLE "database_connections" ADD CONSTRAINT "database_connections_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users" ("id");

UPDATE "database_connections" SET "encrypted_uri" = '' WHERE "encrypted_uri" IS NULL;

DROP INDEX IF EXISTS "database_connections_live_idx";
ALTER TABLE "database_connections"
  ALTER COLUMN "created_by"    SET NOT NULL,
  ALTER COLUMN "encrypted_uri" SET NOT NULL,
  DROP COLUMN IF EXISTS "ssl",
  DROP COLUMN IF EXISTS "privilege_warning",
  DROP COLUMN IF EXISTS "deleted_at",
  DROP COLUMN IF EXISTS "updated_at";
`;

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
