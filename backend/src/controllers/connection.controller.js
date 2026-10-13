const { Pool }             = require('pg');
const { validationResult } = require('express-validator');
const { encrypt }          = require('../services/encryption.service');
const { extractAndCacheSchema } = require('../services/schemaExtractor');
const DatabaseConnection   = require('../models/DatabaseConnection');
const SchemaCache           = require('../models/SchemaCache');

// POST /api/connections  — Save + test + extract schema
exports.createConnection = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { connection_name, host, port, database_name, db_username, db_password } = req.body;
    const userId = req.user.id;

    // 1. Build plain URI and test connection before saving
    const plainUri = `postgresql://${db_username}:${db_password}@${host}:${port}/${database_name}`;
    const testPool = new Pool({ connectionString: plainUri, connectionTimeoutMillis: 8000 });

    let testClient;
    try {
      testClient = await testPool.connect();
      await testClient.query('SELECT 1');  // Ping test
    } catch (err) {
      return res.status(400).json({
        error: `Connection failed: ${err.message}. Check host, port, credentials, and firewall.`
      });
    } finally {
      if (testClient) testClient.release();
      await testPool.end();
    }

    // 2. Encrypt sensitive fields
    const encrypted_password = encrypt(db_password);
    const encrypted_uri      = encrypt(plainUri);

    // 3. Save connection record
    const conn = await DatabaseConnection.create({
      connection_name, host, port: parseInt(port), database_name,
      db_username, encrypted_password, encrypted_uri,
      created_by: userId, status: 'CONNECTED'
    });

    // 4. Extract and cache schema in background
    const schema = await extractAndCacheSchema(conn.id, encrypted_uri);

    return res.status(201).json({
      message: 'Database connected and schema extracted successfully.',
      connection: {
        id: conn.id, connection_name: conn.connection_name,
        host: conn.host, database_name: conn.database_name, status: conn.status
      },
      schema_table_count: schema.tables.length
    });
  } catch (err) {
    console.error('Create connection error:', err);
    return res.status(500).json({ error: 'Internal server error creating connection.' });
  }
};

// GET /api/connections  — List all connections for this user
exports.getConnections = async (req, res) => {
  try {
    const connections = await DatabaseConnection.findAll({
      where: { created_by: req.user.id },
      attributes: ['id','connection_name','host','database_name','status','created_at'],
      order: [['created_at','DESC']]
    });
    return res.status(200).json({ connections });
  } catch (err) {
    console.error('Get connections error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /api/connections/:id/schema  — Retrieve cached schema
exports.getSchema = async (req, res) => {
  try {
    const cache = await SchemaCache.findOne({ where: { connection_id: req.params.id } });
    if (!cache) return res.status(404).json({ error: 'Schema not yet extracted for this connection.' });
    return res.status(200).json({ schema: cache.schema_json, last_synced_at: cache.last_synced_at });
  } catch (err) {
    console.error('Get schema error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  }
};
