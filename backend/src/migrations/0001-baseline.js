/**
 * 0001 — Baseline: the four tables (and two enum types) exactly as the
 * original models created them with sequelize.sync().
 *
 * Idempotent: every statement is IF NOT EXISTS, so it also succeeds on a
 * database that was already created by sync() — it just records itself as run.
 */
const UP = `
DO $$ BEGIN
  IF to_regtype('enum_roles_role_name') IS NULL THEN
    CREATE TYPE "enum_roles_role_name" AS ENUM ('ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER');
  END IF;
  IF to_regtype('enum_users_status') IS NULL THEN
    CREATE TYPE "enum_users_status" AS ENUM ('ACTIVE', 'SUSPENDED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "roles" (
  "id"          UUID PRIMARY KEY,
  "role_name"   "enum_roles_role_name" NOT NULL UNIQUE,
  "description" VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS "users" (
  "id"              UUID PRIMARY KEY,
  "name"            VARCHAR(255) NOT NULL,
  "email"           VARCHAR(255) NOT NULL UNIQUE,
  "password_hash"   VARCHAR(255) NOT NULL,
  "role"            UUID NOT NULL REFERENCES "roles" ("id") ON DELETE NO ACTION ON UPDATE CASCADE,
  "organization_id" UUID,
  "status"          "enum_users_status" DEFAULT 'ACTIVE',
  "login_attempts"  INTEGER DEFAULT 0,
  "locked_until"    TIMESTAMPTZ,
  "created_at"      TIMESTAMPTZ NOT NULL,
  "updated_at"      TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS "database_connections" (
  "id"                 UUID PRIMARY KEY,
  "connection_name"    VARCHAR(255) NOT NULL,
  "db_type"            VARCHAR(20)  NOT NULL DEFAULT 'postgresql',
  "host"               VARCHAR(255) NOT NULL,
  "port"               INTEGER      NOT NULL DEFAULT 5432,
  "database_name"      VARCHAR(255) NOT NULL,
  "db_username"        VARCHAR(255) NOT NULL,
  "encrypted_password" TEXT NOT NULL,
  "encrypted_uri"      TEXT NOT NULL,
  "status"             VARCHAR(20) NOT NULL DEFAULT 'CONNECTED',
  "created_by"         UUID NOT NULL REFERENCES "users" ("id"),
  "created_at"         TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS "schema_cache" (
  "id"             UUID PRIMARY KEY,
  "connection_id"  UUID NOT NULL UNIQUE REFERENCES "database_connections" ("id"),
  "schema_json"    JSONB NOT NULL,
  "last_synced_at" TIMESTAMPTZ NOT NULL
);
`;

const DOWN = `
DROP TABLE IF EXISTS "schema_cache";
DROP TABLE IF EXISTS "database_connections";
DROP TABLE IF EXISTS "users";
DROP TABLE IF EXISTS "roles";
DROP TYPE  IF EXISTS "enum_users_status";
DROP TYPE  IF EXISTS "enum_roles_role_name";
`;

const run = (sequelize, sql) => sequelize.transaction(t => sequelize.query(sql, { transaction: t }));

module.exports = {
  up:   ({ context: { sequelize } }) => run(sequelize, UP),
  down: ({ context: { sequelize } }) => run(sequelize, DOWN),
};
