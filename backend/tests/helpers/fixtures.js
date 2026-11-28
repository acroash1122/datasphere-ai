/**
 * Shared test helpers: data reset, user / workspace / connection fixtures,
 * tokens, and teardown. The schema itself is created once per run by
 * tests/setup/globalSetup.js (migrations on datasphere_test).
 */
const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const { sequelize, Role, Workspace, User, DatabaseConnection } = require('../../src/models');
const { encrypt }       = require('../../src/services/encryption.service');
const { closeAllPools } = require('../../src/services/poolRegistry');
const { extractAndCacheSchema } = require('../../src/services/schemaExtractor');
const { decryptConfig } = require('../../src/services/connectionConfig');

const PASSWORD = 'Passw0rd!';
let passwordHash;           // bcrypt cost 4: fast fixtures, compare() still works
let counter = 0;

const DEMO = {
  host:     process.env.SYSTEM_DB_HOST,
  port:     parseInt(process.env.SYSTEM_DB_PORT, 10),
  database: process.env.TEST_DEMO_DB_NAME,
  superuser: { user: process.env.SYSTEM_DB_USER, password: process.env.SYSTEM_DB_PASS },
  readonly:  { user: process.env.TEST_DEMO_RO_USER, password: process.env.TEST_DEMO_RO_PASS },
};

const unique = (prefix) => `${prefix}-${Date.now().toString(36)}-${++counter}`;

// Wipe all data rows (roles and the migration log stay).
// audit_events is append-only: its TRUNCATE trigger is switched off for this
// one statement, inside a transaction, on the throwaway test database only.
// (The test role owns the table, which is exactly why production should run
// the app as a role that does NOT own audit_events.)
async function resetData() {
  await require('../setup/assertDisposable')(sequelize);
  await sequelize.transaction(async (transaction) => {
    const q = (sql) => sequelize.query(sql, { transaction });
    await q('ALTER TABLE "audit_events" DISABLE TRIGGER "audit_no_truncate"');
    await q('TRUNCATE "audit_events", "saved_insights", "schema_cache", "database_connections", ' +
            '"users", "workspaces" RESTART IDENTITY CASCADE');
    await q('ALTER TABLE "audit_events" ENABLE TRIGGER "audit_no_truncate"');
  });
}

async function createWorkspace(name = unique('Workspace')) {
  return Workspace.create({ name });
}

async function createUser({ role = 'ROLE_ADMIN', workspace, status = 'ACTIVE', name, email } = {}) {
  if (!passwordHash) passwordHash = await bcrypt.hash(PASSWORD, 4);
  const ws = workspace || await createWorkspace();
  const roleRecord = await Role.findOne({ where: { role_name: role } });
  const user = await User.create({
    name:          name  || unique(role.toLowerCase()),
    email:         email || `${unique('user')}@example.com`.toLowerCase(),
    password_hash: passwordHash,
    role_id:       roleRecord.id,
    workspace_id:  ws.id,
    status,
  });
  user.roleName = role;
  return user;
}

// Same claims as auth.controller issueToken()
function tokenFor(user, { expiresIn = '60m', roleName } = {}) {
  return jwt.sign(
    { user_id: user.id, email: user.email, role: roleName || user.roleName, workspace_id: user.workspace_id },
    process.env.JWT_SECRET,
    { expiresIn }
  );
}

const authHeader = (user, opts) => ({ Authorization: `Bearer ${tokenFor(user, opts)}` });

/**
 * Insert a connection row pointing at the demo DB (as the test superuser) and,
 * by default, extract + cache its real schema. Bypasses the HTTP layer so the
 * RBAC / ownership tests stay fast.
 */
async function createConnection({ workspace_id, created_by, withSchema = true, overrides = {} }) {
  const conn = await DatabaseConnection.create({
    workspace_id,
    created_by,
    connection_name:    unique('conn'),
    host:               DEMO.host,
    port:               DEMO.port,
    database_name:      DEMO.database,
    db_username:        DEMO.superuser.user,
    encrypted_password: encrypt(DEMO.superuser.password),
    ssl:                false,
    status:             'CONNECTED',
    ...overrides,
  });
  if (withSchema) await extractAndCacheSchema(conn.id, decryptConfig(conn));
  return conn;
}

// Minimal fake schema (no DB round trip) for tests that never touch the user DB
async function createConnectionWithFakeSchema({ workspace_id, created_by }) {
  const { saveSchema } = require('../../src/services/schemaExtractor');
  const conn = await createConnection({ workspace_id, created_by, withSchema: false });
  await saveSchema(conn.id, {
    tables: [{ name: 'orders', row_count: 1, columns: [{ name: 'id', type: 'integer', nullable: false,
      is_primary_key: true, is_foreign_key: false, references_table: null, references_column: null }] }],
    extracted_at: new Date().toISOString(),
  });
  return conn;
}

async function closeAll() {
  await closeAllPools();
  await sequelize.close();
}

module.exports = {
  PASSWORD, DEMO, unique,
  resetData, createWorkspace, createUser, tokenFor, authHeader,
  createConnection, createConnectionWithFakeSchema, closeAll,
};
