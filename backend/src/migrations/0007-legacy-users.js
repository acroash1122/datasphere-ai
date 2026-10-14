/**
 * 0007 — Reconcile a legacy `users` table.
 *
 * Databases created by an earlier DataSphere iteration (sync() with older models)
 * have a users table that 0001's CREATE TABLE IF NOT EXISTS skipped:
 *   - "full_name" instead of "name"
 *   - "role" as enum_users_role (SYSTEM_ADMIN, MANAGER, DATA_ANALYST, EMPLOYEE,
 *     ADMINISTRATOR, EDITOR, VIEWER) instead of a UUID FK to roles
 *   - no "organization_id"
 *   - dozens of duplicate UNIQUE (email) constraints left by sync({ alter: true })
 *
 * Every step checks the current shape first, so on a database created by 0001
 * this migration changes nothing. A copy of the legacy rows is kept in
 * "users_legacy_backup" before anything is converted.
 *
 * Legacy role mapping (SDD user classes → the Admin/Editor/Viewer matrix):
 *   SYSTEM_ADMIN, ADMINISTRATOR      → ROLE_ADMIN
 *   MANAGER, DATA_ANALYST, EDITOR    → ROLE_EDITOR
 *   EMPLOYEE, VIEWER (and anything else) → ROLE_VIEWER
 */
const UP = `
DO $$
DECLARE
  legacy_role BOOLEAN;
  c RECORD;
BEGIN
  -- Make sure the three roles exist (normally seeded at startup, which runs after migrations)
  INSERT INTO "roles" ("id", "role_name", "description") VALUES
    (gen_random_uuid(), 'ROLE_ADMIN',  'Full system access, user management, workspace configuration'),
    (gen_random_uuid(), 'ROLE_EDITOR', 'Create & edit dashboards, generate reports, access analytics'),
    (gen_random_uuid(), 'ROLE_VIEWER', 'Read-only access to dashboards, reports, and KPIs')
  ON CONFLICT ("role_name") DO NOTHING;

  SELECT udt_name <> 'uuid' INTO legacy_role
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'role';

  IF (legacy_role OR EXISTS (SELECT 1 FROM information_schema.columns
                             WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'full_name'))
     AND to_regclass('public.users_legacy_backup') IS NULL THEN
    CREATE TABLE "users_legacy_backup" AS SELECT * FROM "users";
  END IF;

  -- 1. full_name -> name
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'full_name')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'name') THEN
    ALTER TABLE "users" RENAME COLUMN "full_name" TO "name";
  END IF;

  -- 2. enum role -> UUID FK to roles
  IF legacy_role THEN
    ALTER TABLE "users" ADD COLUMN "role_uuid" UUID;
    UPDATE "users" u SET "role_uuid" = r."id"
    FROM "roles" r
    WHERE r."role_name"::text = CASE u."role"::text
      WHEN 'SYSTEM_ADMIN'  THEN 'ROLE_ADMIN'
      WHEN 'ADMINISTRATOR' THEN 'ROLE_ADMIN'
      WHEN 'MANAGER'       THEN 'ROLE_EDITOR'
      WHEN 'DATA_ANALYST'  THEN 'ROLE_EDITOR'
      WHEN 'EDITOR'        THEN 'ROLE_EDITOR'
      ELSE 'ROLE_VIEWER'
    END;
    ALTER TABLE "users" DROP COLUMN "role";
    ALTER TABLE "users" RENAME COLUMN "role_uuid" TO "role";
    ALTER TABLE "users" ALTER COLUMN "role" SET NOT NULL;
    ALTER TABLE "users" ADD CONSTRAINT "users_role_fkey"
      FOREIGN KEY ("role") REFERENCES "roles" ("id") ON DELETE NO ACTION ON UPDATE CASCADE;
  END IF;

  -- 3. organization_id
  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "organization_id" UUID;

  -- 4. Keep exactly one UNIQUE (email) constraint
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.users'::regclass AND conname = 'users_email_key') THEN
    ALTER TABLE "users" ADD CONSTRAINT "users_email_key" UNIQUE ("email");
  END IF;
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.users'::regclass AND contype = 'u'
             AND conname ~ '^users_email_key[0-9]+$' LOOP
    EXECUTE format('ALTER TABLE "users" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
`;

// Only undoes what this migration converted (detected by the backup table).
const DOWN = `
DO $$
BEGIN
  IF to_regclass('public.users_legacy_backup') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'users_legacy_backup' AND column_name = 'full_name') THEN
    ALTER TABLE "users" RENAME COLUMN "name" TO "full_name";
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'users_legacy_backup'
               AND column_name = 'role' AND udt_name <> 'uuid') THEN
    ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_role_fkey";
    ALTER TABLE "users" RENAME COLUMN "role" TO "role_uuid";
    ALTER TABLE "users" ADD COLUMN "role" "enum_users_role";
    UPDATE "users" u SET "role" = b."role" FROM "users_legacy_backup" b WHERE b."id" = u."id";
    UPDATE "users" u SET "role" = CASE r."role_name"::text
        WHEN 'ROLE_ADMIN' THEN 'ADMINISTRATOR' WHEN 'ROLE_EDITOR' THEN 'EDITOR' ELSE 'VIEWER' END::"enum_users_role"
      FROM "roles" r WHERE r."id" = u."role_uuid" AND u."role" IS NULL;
    ALTER TABLE "users" DROP COLUMN "role_uuid";
  END IF;
  DROP TABLE "users_legacy_backup";
END $$;
`;

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
