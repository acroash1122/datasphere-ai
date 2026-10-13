const { validationResult } = require('express-validator');
const { encrypt, decrypt } = require('../services/encryption.service');
const { resolveSsl, buildPgConfig, decryptConfig } = require('../services/connectionConfig');
const { testConnection }   = require('../services/connectionTester');
const { extractSchema, computeSchemaHash, saveSchema } = require('../services/schemaExtractor');
const { evictPool }        = require('../services/poolRegistry');
const { sequelize, DatabaseConnection, SchemaCache } = require('../models');
const logger               = require('../config/logger');
const audit                = require('../services/audit.service');

// Connections belong to a WORKSPACE (not to the admin who created them), so
// Editors and Viewers in the same workspace see them. Every :connectionId
// route runs loadConnection first, which puts the row on req.dbConnection.

// Public shape — never includes the (encrypted) password
function formatConnection(c) {
  return {
    id:                c.id,
    connection_name:   c.connection_name,
    db_type:           c.db_type,
    host:              c.host,
    port:              c.port,
    database_name:     c.database_name,
    db_username:       c.db_username,
    ssl:               c.ssl,
    status:            c.status,
    privilege_warning: c.privilege_warning,
    last_synced_at:    c.SchemaCache ? c.SchemaCache.last_synced_at : (c.last_synced_at || null),
    created_at:        c.created_at,
  };
}

// Audit event for a connection change (own trace id). Never the password.
const connectionEvent = (req, conn, eventType, payload = {}) => audit.record({
  workspaceId: req.user.workspaceId, userId: req.user.id, connectionId: conn.id, eventType,
  payload: { connection_name: conn.connection_name, ...payload },
});

const SETTINGS = ['connection_name', 'host', 'port', 'database_name', 'db_username', 'ssl'];

function connectionFailed(res, err) {
  return res.status(400).json({
    error: `Connection failed: ${err.message}. Check host, port, credentials, SSL, and firewall.`,
  });
}

// POST /api/connections  — Test + privilege check + extract schema + save
exports.createConnection = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { connection_name, host, port, database_name, db_username, db_password } = req.body;
    const ssl    = resolveSsl(host, req.body.ssl);
    const config = buildPgConfig({ host, port, database_name, db_username, password: db_password, ssl });

    // 1. Test the connection (config object, no URI) and check write privileges
    let privilegeWarning;
    try {
      ({ privilegeWarning } = await testConnection(config));
    } catch (err) {
      return connectionFailed(res, err);
    }

    // 2. Extract the schema before saving anything
    let schema;
    try {
      schema = await extractSchema(config);
    } catch (err) {
      return res.status(400).json({ error: `Connected, but schema extraction failed: ${err.message}` });
    }

    // 3. Save the connection (password encrypted, no URI) + schema cache together
    const conn = await sequelize.transaction(async (transaction) => {
      const created = await DatabaseConnection.create({
        workspace_id:       req.user.workspaceId,
        created_by:         req.user.id,
        connection_name,
        host,
        port:               parseInt(port, 10),
        database_name,
        db_username,
        encrypted_password: encrypt(db_password),
        ssl,
        privilege_warning:  privilegeWarning,
        status:             'CONNECTED',
      }, { transaction });
      const saved = await saveSchema(created.id, schema, { transaction });
      created.last_synced_at = saved.last_synced_at;
      return created;
    });

    await connectionEvent(req, conn, 'CONNECTION_CREATED', {
      host: conn.host, port: conn.port, database_name: conn.database_name, db_username: conn.db_username,
      ssl: conn.ssl, privilege_warning: privilegeWarning, schema_table_count: schema.tables.length,
    });

    return res.status(201).json({
      message:            'Database connected and schema extracted successfully.',
      connection:         formatConnection(conn),
      schema_table_count: schema.tables.length,
      privilege_warning:  privilegeWarning,
    });
  } catch (err) {
    logger.error('Create connection error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error creating connection.' });
  }
};

// GET /api/connections  — All live connections in the caller's workspace
exports.getConnections = async (req, res) => {
  try {
    const connections = await DatabaseConnection.findAll({
      where: { workspace_id: req.user.workspaceId },
      attributes: ['id', 'connection_name', 'db_type', 'host', 'port', 'database_name',
                   'db_username', 'ssl', 'status', 'privilege_warning', 'created_at'],
      include: [{ model: SchemaCache, as: 'SchemaCache', attributes: ['last_synced_at'] }],
      order: [['created_at', 'DESC']],
    });
    return res.status(200).json({ connections: connections.map(formatConnection) });
  } catch (err) {
    logger.error('Get connections error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// PUT /api/connections/:connectionId  — Edit. Re-tests BEFORE saving: untested
// credentials are never stored. db_password may be omitted to keep the old one.
exports.updateConnection = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const conn = req.dbConnection;
    const { connection_name, host, port, database_name, db_username, db_password } = req.body;

    // SSL: explicit value wins; a new host gets the cloud-host default; else keep
    let ssl;
    if (typeof req.body.ssl === 'boolean') ssl = req.body.ssl;
    else if (host !== conn.host)           ssl = resolveSsl(host);
    else                                   ssl = conn.ssl;

    const passwordChanged = typeof db_password === 'string' && db_password.length > 0;
    const password = passwordChanged ? db_password : decrypt(conn.encrypted_password);
    const config   = buildPgConfig({ host, port, database_name, db_username, password, ssl });

    // 1. Re-test with the NEW settings — nothing is saved if this fails
    let privilegeWarning;
    try {
      ({ privilegeWarning } = await testConnection(config));
    } catch (err) {
      return connectionFailed(res, err);
    }

    // 2. Re-extract the schema (it may be a different database now)
    let schema;
    try {
      schema = await extractSchema(config);
    } catch (err) {
      return res.status(400).json({ error: `Connected, but schema extraction failed: ${err.message}` });
    }

    const before = Object.fromEntries(SETTINGS.map(k => [k, conn[k]]));

    // 3. Save row + schema cache together
    const saved = await sequelize.transaction(async (transaction) => {
      const updates = {
        connection_name, host, port: parseInt(port, 10), database_name, db_username,
        ssl, privilege_warning: privilegeWarning, status: 'CONNECTED',
      };
      if (passwordChanged) updates.encrypted_password = encrypt(db_password);
      await conn.update(updates, { transaction });
      return saveSchema(conn.id, schema, { transaction });
    });

    // 4. The old pool holds the old host / credentials
    await evictPool(conn.id);

    const changed = SETTINGS.filter(k => String(before[k]) !== String(conn[k]));
    await connectionEvent(req, conn, 'CONNECTION_UPDATED', {
      changed_fields: changed, password_changed: passwordChanged,
      host: conn.host, port: conn.port, database_name: conn.database_name, db_username: conn.db_username,
      ssl: conn.ssl, privilege_warning: privilegeWarning,
    });

    conn.last_synced_at = saved.last_synced_at;
    return res.status(200).json({
      message:            'Connection updated and schema re-extracted.',
      connection:         formatConnection(conn),
      schema_table_count: schema.tables.length,
      privilege_warning:  privilegeWarning,
    });
  } catch (err) {
    logger.error('Update connection error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error updating connection.' });
  }
};

// DELETE /api/connections/:connectionId  — Soft delete (sets deleted_at) so
// audit events that reference the connection keep a valid foreign key
exports.deleteConnection = async (req, res) => {
  try {
    const conn = req.dbConnection;
    await conn.destroy();          // paranoid model → UPDATE ... SET deleted_at = now()
    await evictPool(conn.id);
    await connectionEvent(req, conn, 'CONNECTION_DELETED', { host: conn.host, database_name: conn.database_name });
    return res.status(200).json({ message: 'Connection deleted.' });
  } catch (err) {
    logger.error('Delete connection error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /api/connections/:connectionId/schema  — Retrieve cached schema
exports.getSchema = async (req, res) => {
  try {
    const cache = await SchemaCache.findOne({ where: { connection_id: req.dbConnection.id } });
    if (!cache) return res.status(404).json({ error: 'Schema not yet extracted for this connection.' });
    return res.status(200).json({
      schema:         cache.schema_json,
      last_synced_at: cache.last_synced_at,
      schema_hash:    cache.schema_hash,
    });
  } catch (err) {
    logger.error('Get schema error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /api/connections/:connectionId/refresh  — Re-extract; compare SHA-256
// of the tables with the stored hash; "No changes" when equal.
// last_synced_at is updated either way.
exports.refreshSchema = async (req, res) => {
  try {
    const conn = req.dbConnection;

    let schema;
    try {
      schema = await extractSchema(decryptConfig(conn));
    } catch (err) {
      await conn.update({ status: 'ERROR' });
      return res.status(400).json({ error: `Schema refresh failed: ${err.message}` });
    }

    const previous = await SchemaCache.findOne({
      where: { connection_id: conn.id }, attributes: ['schema_hash'],
    });
    const changed = !previous || previous.schema_hash !== computeSchemaHash(schema.tables);

    // Always store the fresh copy (approximate row counts may have moved)
    const saved = await saveSchema(conn.id, schema);
    if (conn.status !== 'CONNECTED') await conn.update({ status: 'CONNECTED' });
    await connectionEvent(req, conn, 'SCHEMA_REFRESHED', {
      changed, schema_table_count: schema.tables.length, schema_hash: saved.schema_hash || null,
    });

    return res.status(200).json({
      changed,
      message:            changed ? 'Schema updated.' : 'No changes',
      last_synced_at:     saved.last_synced_at,
      schema_table_count: schema.tables.length,
    });
  } catch (err) {
    logger.error('Refresh schema error', { error: err.message });
    return res.status(500).json({ error: 'Internal server error.' });
  }
};
