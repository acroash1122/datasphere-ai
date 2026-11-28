/**
 * Connections (plan 1.4 / 1.5) against the real demo DB on the test cluster:
 * config-object connections (URI-hostile passwords), SSL default, write-
 * privilege warning, schema extraction (PK/FK, row counts), refresh by hash,
 * edit re-tests before saving, soft delete + pool eviction. Plus the
 * connection policy: DataSphere's own system DB is refused (create / edit /
 * refresh), ALLOWED_DB_HOSTS, BLOCK_SUPERUSER_CONNECTIONS, and failures are
 * reported as generic categories (no raw driver text → no port probing).
 *
 * NOTE: the test cluster uses trust auth, so a wrong password would still
 * connect. That is why the "password passed verbatim, no URI" guarantee is ALSO
 * unit-tested on the config builder below.
 */
const crypto  = require('crypto');
const pg      = require('pg');
const request = require('supertest');
const app     = require('../src/app');
const { DatabaseConnection, SchemaCache } = require('../src/models');
const { encrypt, decrypt } = require('../src/services/encryption.service');
const { buildPgConfig, decryptConfig, resolveSsl, isCloudHost } = require('../src/services/connectionConfig');
const {
  privilegeWarningFrom, connectionFailureCategory, isSystemSchema, CONNECTION_FAILURES, SYSTEM_DB_MESSAGE,
} = require('../src/services/connectionTester');
const { computeSchemaHash }    = require('../src/services/schemaExtractor');
const poolRegistry = require('../src/services/poolRegistry');
const { DEMO, unique, resetData, createUser, authHeader, closeAll } = require('./helpers/fixtures');

// A throwaway SELECT-only role whose password would break any URI parser
const SUFFIX       = crypto.randomBytes(4).toString('hex');
const AT_ROLE      = `ds_test_at_${SUFFIX}`;
const AT_PASSWORD  = 'p@ss:w0rd@evil.host:5432/db?sslmode=disable#frag';
const SCRATCH_DB   = `datasphere_conn_scratch_${SUFFIX}`;
const LOOKALIKE_DB = `datasphere_conn_sysfp_${SUFFIX}`;   // gains the system-DB fingerprint later

const adminClient = (database) => new pg.Client({
  host: DEMO.host, port: DEMO.port, database,
  user: DEMO.superuser.user, password: DEMO.superuser.password,
});

let admin;

beforeAll(async () => {
  await resetData();
  admin = await createUser({ role: 'ROLE_ADMIN' });

  const demo = adminClient(DEMO.database);
  await demo.connect();
  try {
    await demo.query(`CREATE ROLE ${AT_ROLE} LOGIN PASSWORD ${demo.escapeLiteral(AT_PASSWORD)}`);
    await demo.query(`GRANT CONNECT ON DATABASE ${DEMO.database} TO ${AT_ROLE}`);
    await demo.query(`GRANT USAGE ON SCHEMA public TO ${AT_ROLE}`);
    await demo.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${AT_ROLE}`);
    await demo.query(`CREATE DATABASE ${SCRATCH_DB}`);
    await demo.query(`CREATE DATABASE ${LOOKALIKE_DB}`);
  } finally {
    await demo.end();
  }
});

afterAll(async () => {
  await closeAll();
  const demo = adminClient(DEMO.database);
  await demo.connect();
  try {
    await demo.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);  // first: holds grants too
    await demo.query(`DROP DATABASE IF EXISTS ${LOOKALIKE_DB} WITH (FORCE)`);
    await demo.query(`DROP OWNED BY ${AT_ROLE}`);       // removes its grants in the demo DB
    await demo.query(`DROP ROLE IF EXISTS ${AT_ROLE}`);
  } finally {
    await demo.end();
  }
});

const body = (overrides = {}) => ({
  connection_name: unique('demo'),
  host:            DEMO.host,
  port:            DEMO.port,
  database_name:   DEMO.database,
  db_username:     DEMO.superuser.user,
  db_password:     DEMO.superuser.password,
  ...overrides,
});
const post = (b) => request(app).post('/api/connections').set(authHeader(admin)).send(b);
const put  = (id, b) => request(app).put(`/api/connections/${id}`).set(authHeader(admin)).send(b);
const refresh = (id) => request(app).post(`/api/connections/${id}/refresh`).set(authHeader(admin));

// ── Unit: config objects, SSL default, warning text ──────────────────────────
describe('connectionConfig (unit)', () => {
  test('the password is passed to pg verbatim and no URI is built', () => {
    const cfg = buildPgConfig({
      host: 'db.local', port: '6543', database_name: 'shop', db_username: 'reader', password: AT_PASSWORD, ssl: false,
    });
    expect(cfg).toEqual({
      host: 'db.local', port: 6543, user: 'reader', password: AT_PASSWORD, database: 'shop',
      ssl: false, connectionTimeoutMillis: expect.any(Number),
    });
    expect(cfg).not.toHaveProperty('connectionString');
    expect(Object.values(cfg).some(v => typeof v === 'string' && v.includes('postgresql://'))).toBe(false);
  });

  test('decryptConfig() decrypts the stored password verbatim', () => {
    const cfg = decryptConfig({
      host: 'h', port: 5432, database_name: 'd', db_username: 'u', ssl: true,
      encrypted_password: encrypt(AT_PASSWORD),
    });
    expect(cfg.password).toBe(AT_PASSWORD);
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(cfg).not.toHaveProperty('connectionString');
  });

  test.each([
    ['db.abcd.supabase.co', true], ['ep-x.eu-central-1.aws.neon.tech', true],
    ['mydb.c9akciq32.us-east-1.rds.amazonaws.com', true], ['srv.postgres.database.azure.com', true],
    ['dpg-x.oregon-postgres.render.com', true], ['containers.railway.app', true],
    ['localhost', false], ['127.0.0.1', false], ['db.internal.lan', false],
  ])('SSL defaults for %s → %s', (host, expected) => {
    expect(isCloudHost(host)).toBe(expected);
    expect(resolveSsl(host)).toBe(expected);
  });

  test('an explicit ssl value overrides the host default', () => {
    expect(resolveSsl('db.abcd.supabase.co', false)).toBe(false);
    expect(resolveSsl('localhost', true)).toBe(true);
  });

  test('privilegeWarningFrom()', () => {
    expect(privilegeWarningFrom({ is_superuser: false, writable_tables: [] })).toBeNull();
    expect(privilegeWarningFrom({ is_superuser: true, writable_tables: [] })).toMatch(/superuser/);
    expect(privilegeWarningFrom({ is_superuser: false, writable_tables: ['public.orders'] }))
      .toMatch(/INSERT, UPDATE or DELETE on 1 table\(s\) \(public\.orders\)/);
  });

  test('connection failures map to generic categories', () => {
    const err = (code, message = 'x') => Object.assign(new Error(message), { code });
    expect(connectionFailureCategory(err('28P01', 'password authentication failed for user "bob"'))).toBe('AUTH');
    expect(connectionFailureCategory(err('28000'))).toBe('AUTH');
    expect(connectionFailureCategory(err('3D000', 'database "x" does not exist'))).toBe('NO_DATABASE');
    expect(connectionFailureCategory(err('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.5:6379'))).toBe('UNREACHABLE');
    expect(connectionFailureCategory(err('ENOTFOUND', 'getaddrinfo ENOTFOUND db.internal'))).toBe('UNREACHABLE');
    expect(connectionFailureCategory(err('EHOSTUNREACH'))).toBe('UNREACHABLE');
    expect(connectionFailureCategory(err('ETIMEDOUT'))).toBe('TIMEOUT');
    expect(connectionFailureCategory(err(undefined, 'Connection terminated due to connection timeout'))).toBe('TIMEOUT');
    expect(connectionFailureCategory(err(undefined, 'The server does not support SSL connections'))).toBe('SSL');
    expect(connectionFailureCategory(err('DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate'))).toBe('SSL');
    expect(connectionFailureCategory(err('ECONNRESET', 'read ECONNRESET'))).toBe('OTHER');
    expect(connectionFailureCategory(err('08P01', 'server sent garbage'))).toBe('OTHER');
    expect(CONNECTION_FAILURES.OTHER).toBe('Connection failed. Check host, port, database name and credentials.');
    for (const msg of Object.values(CONNECTION_FAILURES)) expect(msg).toMatch(/^Connection failed/);
  });

  test('isSystemSchema() needs all three fingerprint tables', () => {
    const schema = (...names) => ({ tables: names.map(name => ({ name, columns: [] })) });
    expect(isSystemSchema(schema('SequelizeMeta', 'audit_events', 'database_connections', 'users'))).toBe(true);
    expect(isSystemSchema(schema('audit_events', 'database_connections'))).toBe(false);
    expect(isSystemSchema(schema('orders'))).toBe(false);
    expect(isSystemSchema(null)).toBe(false);
  });

  test('schema hash ignores key order and row counts, but not structure', () => {
    const t = [{ name: 'a', row_count: 1, columns: [{ name: 'id', type: 'integer' }] }];
    const reordered = [{ columns: [{ type: 'integer', name: 'id' }], row_count: 999, name: 'a' }];
    expect(computeSchemaHash(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeSchemaHash(reordered)).toBe(computeSchemaHash(t));
    expect(computeSchemaHash([{ ...t[0], columns: [{ name: 'id', type: 'bigint' }] }])).not.toBe(computeSchemaHash(t));
  });
});

// ── POST /api/connections ────────────────────────────────────────────────────
describe('POST /api/connections', () => {
  test('a password containing @ and : connects; only the encrypted password is stored', async () => {
    const res = await post(body({ db_username: AT_ROLE, db_password: AT_PASSWORD }));

    expect(res.status).toBe(201);
    expect(res.body.privilege_warning).toBeNull();
    expect(res.body.schema_table_count).toBeGreaterThanOrEqual(4);
    expect(res.body.connection).toMatchObject({ db_username: AT_ROLE, ssl: false, status: 'CONNECTED' });
    expect(JSON.stringify(res.body)).not.toContain(AT_PASSWORD);

    const row = await DatabaseConnection.findByPk(res.body.connection.id);
    expect(row.encrypted_uri).toBeNull();
    expect(row.encrypted_password).not.toContain(AT_PASSWORD);
    expect(decrypt(row.encrypted_password)).toBe(AT_PASSWORD);
    expect(row.workspace_id).toBe(admin.workspace_id);
    expect(row.created_by).toBe(admin.id);
  });

  test('superuser → privilege_warning is set', async () => {
    const res = await post(body());
    expect(res.status).toBe(201);
    expect(res.body.privilege_warning).toMatch(/superuser/);
    expect(res.body.connection.privilege_warning).toBe(res.body.privilege_warning);
  });

  test('datasphere_ro (SELECT only) → privilege_warning is null', async () => {
    const res = await post(body({ db_username: DEMO.readonly.user, db_password: DEMO.readonly.password }));
    expect(res.status).toBe(201);
    expect(res.body.privilege_warning).toBeNull();
  });

  test('a role with write grants gets a warning naming the tables', async () => {
    const demo = adminClient(DEMO.database);
    await demo.connect();
    await demo.query(`GRANT INSERT ON public.orders TO ${AT_ROLE}`);
    try {
      const res = await post(body({ db_username: AT_ROLE, db_password: AT_PASSWORD }));
      expect(res.status).toBe(201);
      expect(res.body.privilege_warning).toMatch(/1 table\(s\) \(public\.orders\)/);
    } finally {
      await demo.query(`REVOKE INSERT ON public.orders FROM ${AT_ROLE}`);
      await demo.end();
    }
  });

  test('ssl defaults to false for localhost (stored on the row)', async () => {
    const res = await post(body());
    const row = await DatabaseConnection.findByPk(res.body.connection.id);
    expect(row.ssl).toBe(false);
  });

  test('the cached schema has tables, PK/FK info, row counts, no duplicate columns', async () => {
    const created = await post(body({ db_username: DEMO.readonly.user, db_password: DEMO.readonly.password }));
    const res = await request(app).get(`/api/connections/${created.body.connection.id}/schema`).set(authHeader(admin));

    expect(res.status).toBe(200);
    expect(res.body.schema_hash).toMatch(/^[0-9a-f]{64}$/);
    const tables = Object.fromEntries(res.body.schema.tables.map(t => [t.name, t]));
    expect(Object.keys(tables)).toEqual(expect.arrayContaining(['customers', 'products', 'orders', 'order_items']));

    const orders = tables.orders;
    expect(orders.row_count).toBeGreaterThan(0);
    const cols = Object.fromEntries(orders.columns.map(c => [c.name, c]));
    expect(new Set(orders.columns.map(c => c.name)).size).toBe(orders.columns.length);
    expect(cols.id).toMatchObject({ is_primary_key: true, is_foreign_key: false });
    expect(cols.customer_id).toMatchObject({
      is_primary_key: false, is_foreign_key: true, references_table: 'customers', references_column: 'id',
    });
  });

  test('unreachable host → 400 with a generic category (no driver text) and nothing is saved', async () => {
    const before = await DatabaseConnection.count({ paranoid: false });
    const res = await post(body({ host: 'no-such-host.invalid' }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CONNECTION_FAILURES.UNREACHABLE);
    expect(res.body.error).not.toMatch(/no-such-host|ENOTFOUND|getaddrinfo/);
    expect(await DatabaseConnection.count({ paranoid: false })).toBe(before);
  });

  test('wrong port → 400, the same category, no address or errno echoed', async () => {
    const res = await post(body({ port: 1 }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CONNECTION_FAILURES.UNREACHABLE);
    expect(res.body.error).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|:1\b/);
  });

  test('unknown database → 400 "database does not exist" (name not echoed)', async () => {
    const res = await post(body({ database_name: `missing_${SUFFIX}` }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CONNECTION_FAILURES.NO_DATABASE);
    expect(res.body.error).not.toContain(SUFFIX);
  });

  test('DataSphere\'s own system database is refused (400) and nothing is saved', async () => {
    const before = await DatabaseConnection.count({ paranoid: false });
    const res = await post(body({ database_name: process.env.SYSTEM_DB_NAME }));   // datasphere_test
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SYSTEM_DB_MESSAGE);
    expect(res.body.error).toBe("This is DataSphere's own system database and cannot be used as a data source.");
    expect(await DatabaseConnection.count({ paranoid: false })).toBe(before);
    // ...also with a SELECT-only role that cannot read those tables (pg_class check)
    const ro = await post(body({ database_name: process.env.SYSTEM_DB_NAME, db_username: AT_ROLE, db_password: AT_PASSWORD }));
    expect(ro.status).toBe(400);
    expect(ro.body.error).toBe(SYSTEM_DB_MESSAGE);
  });

  test('ALLOWED_DB_HOSTS: only listed hosts (case-insensitive); unset allows all', async () => {
    const saved = process.env.ALLOWED_DB_HOSTS;
    try {
      process.env.ALLOWED_DB_HOSTS = 'db.allowed.example, 10.1.2.3';
      const before = await DatabaseConnection.count({ paranoid: false });
      const refused = await post(body());                                   // host: localhost
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatch(/not allowed on this server/);
      expect(await DatabaseConnection.count({ paranoid: false })).toBe(before);

      process.env.ALLOWED_DB_HOSTS = ` DB.Allowed.Example , ${DEMO.host.toUpperCase()} `;
      expect((await post(body())).status).toBe(201);

      process.env.ALLOWED_DB_HOSTS = '';
      expect((await post(body())).status).toBe(201);
    } finally {
      process.env.ALLOWED_DB_HOSTS = saved;
    }
  });

  test('BLOCK_SUPERUSER_CONNECTIONS=true refuses superusers; a read-only role still connects', async () => {
    const saved = process.env.BLOCK_SUPERUSER_CONNECTIONS;
    try {
      process.env.BLOCK_SUPERUSER_CONNECTIONS = 'true';
      const su = await post(body());
      expect(su.status).toBe(400);
      expect(su.body.error).toMatch(/superuser/);
      const ro = await post(body({ db_username: DEMO.readonly.user, db_password: DEMO.readonly.password }));
      expect(ro.status).toBe(201);
    } finally {
      process.env.BLOCK_SUPERUSER_CONNECTIONS = saved;
    }
  });

  test.each([
    ['missing password', { db_password: '' },     /Password is required/],
    ['bad port',         { port: 70000 },         /Port must be/],
    ['missing host',     { host: '' },            /Host is required/],
    ['non-boolean ssl',  { ssl: 'maybe' },        /ssl must be/],
  ])('validation: %s → 422', async (_label, overrides, message) => {
    const res = await post(body(overrides));
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(message);
  });
});

// ── Refresh ──────────────────────────────────────────────────────────────────
describe('POST /api/connections/:connectionId/refresh', () => {
  test('refresh twice on an unchanged DB → second says "No changes"; last_synced_at moves', async () => {
    const created = await post(body({ db_username: DEMO.readonly.user, db_password: DEMO.readonly.password }));
    const id = created.body.connection.id;

    const first  = await refresh(id);
    const second = await refresh(id);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ changed: false, message: 'No changes' });
    expect(second.body.schema_table_count).toBe(created.body.schema_table_count);
    expect(new Date(second.body.last_synced_at) > new Date(first.body.last_synced_at)).toBe(true);
  });

  test('a real schema change is detected, then "No changes"', async () => {
    const created = await post(body({ database_name: SCRATCH_DB }));
    expect(created.status).toBe(201);
    expect(created.body.schema_table_count).toBe(0);
    const id = created.body.connection.id;

    const scratch = adminClient(SCRATCH_DB);
    await scratch.connect();
    await scratch.query('CREATE TABLE widgets (id SERIAL PRIMARY KEY, label TEXT)');
    await scratch.end();

    const changed = await refresh(id);
    expect(changed.body).toMatchObject({ changed: true, message: 'Schema updated.', schema_table_count: 1 });

    const same = await refresh(id);
    expect(same.body).toMatchObject({ changed: false, message: 'No changes', schema_table_count: 1 });

    const cache = await SchemaCache.findOne({ where: { connection_id: id } });
    expect(cache.schema_json.tables[0].name).toBe('widgets');
    expect(cache.schema_hash).toBe(computeSchemaHash(cache.schema_json.tables));
  });

  test('keys: same-named tables in other schemas do not leak in; composite FKs pair correctly', async () => {
    const scratch = adminClient(SCRATCH_DB);
    await scratch.connect();
    await scratch.query(`
      CREATE SCHEMA other;
      CREATE TABLE other.parts (code TEXT PRIMARY KEY, id INT, ref INT);
      CREATE TABLE public.parts (id INT, rev INT, code TEXT, PRIMARY KEY (id, rev));
      CREATE TABLE public.part_notes (
        note_id SERIAL PRIMARY KEY, part_id INT, part_rev INT,
        FOREIGN KEY (part_id, part_rev) REFERENCES public.parts (id, rev));
      GRANT USAGE ON SCHEMA public TO ${AT_ROLE};
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${AT_ROLE};
    `);
    await scratch.end();

    // Extract as the SELECT-only role (keys must still be visible)
    const created = await post(body({ database_name: SCRATCH_DB, db_username: AT_ROLE, db_password: AT_PASSWORD }));
    expect(created.status).toBe(201);
    const cache = await SchemaCache.findOne({ where: { connection_id: created.body.connection.id } });
    const tables = Object.fromEntries(cache.schema_json.tables.map(t => [t.name, t]));
    const cols = (t) => Object.fromEntries(tables[t].columns.map(c => [c.name, c]));

    expect(tables.parts.columns.map(c => c.name)).toEqual(['id', 'rev', 'code']);   // no other.parts columns
    expect(cols('parts').id.is_primary_key).toBe(true);
    expect(cols('parts').rev.is_primary_key).toBe(true);
    expect(cols('parts').code.is_primary_key).toBe(false);                           // PK only in other.parts
    expect(cols('part_notes').part_id).toMatchObject({ is_foreign_key: true, references_table: 'parts', references_column: 'id' });
    expect(cols('part_notes').part_rev).toMatchObject({ is_foreign_key: true, references_table: 'parts', references_column: 'rev' });
  });

  test('an unreachable database → 400 (generic category) and status ERROR', async () => {
    const created = await post(body());
    const row = await DatabaseConnection.findByPk(created.body.connection.id);
    await row.update({ port: 1 });
    const res = await refresh(row.id);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(`Schema refresh failed. ${CONNECTION_FAILURES.UNREACHABLE}`);
    await row.reload();
    expect(row.status).toBe('ERROR');
  });

  test('a database that turns into a system-DB look-alike is refused on refresh; the cache is kept', async () => {
    const created = await post(body({ database_name: LOOKALIKE_DB }));
    expect(created.status).toBe(201);
    const id = created.body.connection.id;
    const cachedBefore = (await SchemaCache.findOne({ where: { connection_id: id } })).schema_hash;

    const db = adminClient(LOOKALIKE_DB);
    await db.connect();
    await db.query(`CREATE TABLE "SequelizeMeta" (name TEXT PRIMARY KEY);
                    CREATE TABLE audit_events (id BIGSERIAL PRIMARY KEY);
                    CREATE TABLE database_connections (id UUID PRIMARY KEY);`);
    await db.end();

    const res = await refresh(id);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SYSTEM_DB_MESSAGE);
    expect((await SchemaCache.findOne({ where: { connection_id: id } })).schema_hash).toBe(cachedBefore);
    expect((await DatabaseConnection.findByPk(id)).status).toBe('ERROR');
  });
});

// ── Edit ─────────────────────────────────────────────────────────────────────
describe('PUT /api/connections/:connectionId', () => {
  let id;

  beforeEach(async () => {
    const created = await post(body({ db_username: AT_ROLE, db_password: AT_PASSWORD }));
    id = created.body.connection.id;
  });

  test('re-tests first: a bad host is rejected and NOTHING is saved', async () => {
    const before = (await DatabaseConnection.findByPk(id)).toJSON();
    const res = await put(id, body({ connection_name: 'renamed', host: 'no-such-host.invalid', db_username: AT_ROLE }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(CONNECTION_FAILURES.UNREACHABLE);
    const after = (await DatabaseConnection.findByPk(id)).toJSON();
    expect(after).toEqual(before);
  });

  test('re-pointing at the system database is refused and NOTHING is saved', async () => {
    const before = (await DatabaseConnection.findByPk(id)).toJSON();
    const res = await put(id, body({ database_name: process.env.SYSTEM_DB_NAME }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SYSTEM_DB_MESSAGE);
    expect((await DatabaseConnection.findByPk(id)).toJSON()).toEqual(before);
  });

  test('ALLOWED_DB_HOSTS is enforced on edit too', async () => {
    const saved = process.env.ALLOWED_DB_HOSTS;
    try {
      process.env.ALLOWED_DB_HOSTS = 'db.allowed.example';
      const res = await put(id, { ...body({ db_username: AT_ROLE }), db_password: undefined });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/not allowed on this server/);
    } finally {
      process.env.ALLOWED_DB_HOSTS = saved;
    }
  });

  test('omitting db_password keeps the old one', async () => {
    const res = await put(id, { ...body({ connection_name: 'renamed', db_username: AT_ROLE }), db_password: undefined });
    expect(res.status).toBe(200);
    expect(res.body.connection.connection_name).toBe('renamed');
    const row = await DatabaseConnection.findByPk(id);
    expect(decrypt(row.encrypted_password)).toBe(AT_PASSWORD);
  });

  test('switching to a superuser re-runs the privilege check and re-extracts the schema', async () => {
    const res = await put(id, body());
    expect(res.status).toBe(200);
    expect(res.body.privilege_warning).toMatch(/superuser/);
    expect(res.body.schema_table_count).toBeGreaterThanOrEqual(4);
    const row = await DatabaseConnection.findByPk(id);
    expect(row.db_username).toBe(DEMO.superuser.user);
    expect(row.privilege_warning).toMatch(/superuser/);
  });

  test('a successful edit evicts the connection pool', async () => {
    poolRegistry.getPool(await DatabaseConnection.findByPk(id));
    expect(poolRegistry.hasPool(id)).toBe(true);
    expect((await put(id, { ...body({ db_username: AT_ROLE }), db_password: undefined })).status).toBe(200);
    expect(poolRegistry.hasPool(id)).toBe(false);
  });
});

// ── Delete ───────────────────────────────────────────────────────────────────
describe('DELETE /api/connections/:connectionId', () => {
  test('soft-deletes and evicts the pool', async () => {
    const created = await post(body({ db_username: DEMO.readonly.user, db_password: DEMO.readonly.password }));
    const id = created.body.connection.id;
    poolRegistry.getPool(await DatabaseConnection.findByPk(id));

    const res = await request(app).delete(`/api/connections/${id}`).set(authHeader(admin));
    expect(res.status).toBe(200);
    expect(poolRegistry.hasPool(id)).toBe(false);
    expect(await DatabaseConnection.findByPk(id)).toBeNull();
    expect((await DatabaseConnection.findByPk(id, { paranoid: false })).deleted_at).toBeInstanceOf(Date);
  });
});
