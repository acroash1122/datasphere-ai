/**
 * Migration 0007 on a database created by an earlier DataSphere iteration:
 * users.full_name, users.role as enum_users_role, duplicate UNIQUE(email)
 * constraints. The real datasphere_system DB had exactly this shape.
 * Plus 0008: stored emails lower-cased unless that would collide.
 */
const { Client }    = require('pg');
const { Sequelize } = require('sequelize');
const { createMigrator } = require('../src/migrator');

const env     = process.env;
const DB_NAME = `datasphere_legacy_test_${require('crypto').randomUUID().replace(/-/g, '')}`;
let created = false;
const resourceEvent = action => {
  if (env.DATASPHERE_EVIDENCE_DIR) require('fs').appendFileSync(require('path').join(env.DATASPHERE_EVIDENCE_DIR, 'resource-events.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), action, database: DB_NAME }) + '\n');
};

const adminClient = (database = 'postgres') => new Client({
  host: env.SYSTEM_DB_HOST, port: Number(env.SYSTEM_DB_PORT),
  user: env.SYSTEM_DB_USER, password: env.SYSTEM_DB_PASS, database,
});

const LEGACY_SQL = `
CREATE TYPE enum_roles_role_name AS ENUM ('ROLE_ADMIN','ROLE_EDITOR','ROLE_VIEWER');
CREATE TYPE enum_users_role AS ENUM ('SYSTEM_ADMIN','MANAGER','DATA_ANALYST','EMPLOYEE','ADMINISTRATOR','EDITOR','VIEWER');
CREATE TYPE enum_users_status AS ENUM ('ACTIVE','INACTIVE','LOCKED','SUSPENDED');
CREATE TABLE roles (id uuid PRIMARY KEY, role_name enum_roles_role_name NOT NULL UNIQUE, description varchar(255));
CREATE TABLE users (
  id uuid PRIMARY KEY, full_name varchar(255) NOT NULL, email varchar(255) NOT NULL,
  password_hash varchar(255), role enum_users_role DEFAULT 'EMPLOYEE',
  status enum_users_status DEFAULT 'ACTIVE', created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL, login_attempts int, locked_until timestamptz);
ALTER TABLE users ADD CONSTRAINT users_email_key  UNIQUE (email);
ALTER TABLE users ADD CONSTRAINT users_email_key1 UNIQUE (email);
ALTER TABLE users ADD CONSTRAINT users_email_key2 UNIQUE (email);
INSERT INTO users VALUES
  (gen_random_uuid(), 'Emp',    'emp@x.com',  'h', 'EMPLOYEE',     'ACTIVE', now(), now(), 0, null),
  (gen_random_uuid(), 'Boss',   'boss@x.com', 'h', 'SYSTEM_ADMIN', 'ACTIVE', now(), now(), 0, null),
  (gen_random_uuid(), 'Mgr',    'mgr@x.com',  'h', 'MANAGER',      'ACTIVE', now(), now(), 0, null),
  (gen_random_uuid(), 'Viewer', 'view@x.com', 'h', 'VIEWER',       'ACTIVE', now(), now(), 0, null);
`;

let sequelize;
const q = async sql => (await sequelize.query(sql))[0];

beforeAll(async () => {
  const admin = adminClient();
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  created = true;
  resourceEvent('created');
  await admin.end();

  const legacy = adminClient(DB_NAME);
  await legacy.connect();
  await legacy.query(LEGACY_SQL);
  await legacy.end();

  sequelize = new Sequelize(DB_NAME, env.SYSTEM_DB_USER, env.SYSTEM_DB_PASS, {
    host: env.SYSTEM_DB_HOST, port: Number(env.SYSTEM_DB_PORT), dialect: 'postgres', logging: false,
  });
});

afterAll(async () => {
  if (sequelize) await sequelize.close();
  if (!created) return;
  const admin = adminClient();
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  resourceEvent('dropped');
  await admin.end();
});

const roleByEmail = async () => Object.fromEntries((await q(`
  SELECT u.email, r.role_name::text AS role FROM users u JOIN roles r ON r.id = u.role
`)).map(r => [r.email, r.role]));

test('all migrations apply to a legacy users table and convert it', async () => {
  const migrator = createMigrator(sequelize, { logger: null });
  const applied = (await migrator.up()).map(m => m.name);
  expect(applied).toContain('0007-legacy-users');

  const cols = (await q(`SELECT column_name, udt_name FROM information_schema.columns
                         WHERE table_name = 'users'`)).reduce((m, c) => ({ ...m, [c.column_name]: c.udt_name }), {});
  expect(cols.name).toBe('varchar');
  expect(cols.full_name).toBeUndefined();
  expect(cols.role).toBe('uuid');
  expect(cols.organization_id).toBe('uuid');

  expect(await roleByEmail()).toEqual({
    'boss@x.com': 'ROLE_ADMIN', 'mgr@x.com': 'ROLE_EDITOR',
    'emp@x.com': 'ROLE_VIEWER', 'view@x.com': 'ROLE_VIEWER',
  });

  const uniques = await q(`SELECT conname FROM pg_constraint WHERE conrelid = 'users'::regclass AND contype = 'u'`);
  expect(uniques.map(u => u.conname).sort()).toEqual([
    'users_email_key', 'users_google_subject_key', 'users_password_reset_hash_key',
  ]);
  expect((await q('SELECT count(*)::int AS n FROM users_legacy_backup'))[0].n).toBe(4);
});

test('0007 down restores the legacy shape and up converts it again', async () => {
  const migrator = createMigrator(sequelize, { logger: null });
  await migrator.down({ to: '0007-legacy-users' });
  const role = (await q(`SELECT udt_name FROM information_schema.columns
                         WHERE table_name = 'users' AND column_name = 'role'`))[0].udt_name;
  expect(role).toBe('enum_users_role');
  expect((await q(`SELECT role::text AS role FROM users WHERE email = 'mgr@x.com'`))[0].role).toBe('MANAGER');

  await migrator.up();
  expect((await roleByEmail())['mgr@x.com']).toBe('ROLE_EDITOR');
});

test('0008 lower-cases emails, skips collisions, is idempotent; down() is a no-op', async () => {
  const m0008 = require('../src/migrations/0008-lowercase-emails');
  const ctx = { context: { sequelize } };
  await q(`INSERT INTO users (id, name, email, password_hash, role, workspace_id, created_at, updated_at)
           SELECT gen_random_uuid(), 'x', v.e, 'h', u.role, u.workspace_id, now(), now()
           FROM (SELECT role, workspace_id FROM users LIMIT 1) u,
                (VALUES ('Mixed.Case+Tag@Gmail.COM'), ('Dup@X.com'), ('dup@x.com')) v(e)`);

  expect(await m0008.up(ctx)).toEqual({ changed: 1, skipped: 1 });
  const emails = (await q('SELECT email FROM users ORDER BY email')).map(r => r.email);
  expect(emails).toContain('mixed.case+tag@gmail.com');           // dots and +tag kept
  expect(emails).toEqual(expect.arrayContaining(['Dup@X.com', 'dup@x.com']));   // collision left alone

  expect(await m0008.up(ctx)).toEqual({ changed: 0, skipped: 1 });   // idempotent
  await expect(m0008.down(ctx)).resolves.toBeUndefined();
  expect((await q(`SELECT count(*)::int AS n FROM users WHERE email = 'mixed.case+tag@gmail.com'`))[0].n).toBe(1);

  const applied = (await q('SELECT name FROM "SequelizeMeta"')).map(r => r.name);
  expect(applied).toContain('0008-lowercase-emails');
});

test('0007 is a no-op on a database created by 0001', async () => {
  // datasphere_test (the normal test DB) was created from scratch by the migrations
  const fresh = new Sequelize(env.SYSTEM_DB_NAME, env.SYSTEM_DB_USER, env.SYSTEM_DB_PASS, {
    host: env.SYSTEM_DB_HOST, port: Number(env.SYSTEM_DB_PORT), dialect: 'postgres', logging: false,
  });
  try {
    const [rows] = await fresh.query(`SELECT to_regclass('public.users_legacy_backup') AS t`);
    expect(rows[0].t).toBeNull();
  } finally {
    await fresh.close();
  }
});
