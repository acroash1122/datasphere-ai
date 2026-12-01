const { SchemaCache, DatabaseConnection } = require('../models');
const service = require('../services/recommendation.service');
const { isSystemSchema, SYSTEM_DB_MESSAGE } = require('../services/connectionTester');
const logger = require('../config/logger');
const { randomUUID } = require('crypto');
const { recommendationFailure } = require('../utils/recommendationErrors');

exports.getRecommendations = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const conn = req.dbConnection;
    if (conn.status !== 'CONNECTED' || !['postgresql', 'mongodb'].includes(conn.db_type)) {
      return res.status(409).json({ error: 'Recommendations need an available database connection.' });
    }
    const stored = await SchemaCache.findOne({ where: { connection_id: conn.id } });
    if (!stored) return res.status(409).json({ error: 'Schema unavailable. Refresh the connection schema.' });
    if (conn.db_type === 'mongodb') {
      const collections = stored.schema_json?.collections;
      const recommendations = (Array.isArray(collections) ? collections : [])
        .filter(({ name }) => typeof name === 'string' && /^[A-Za-z0-9_]+$/.test(name))
        .slice(0, 6)
        .map(({ name }) => ({ id: name, question: `How many ${name} are there?` }));

      return res.json({ connection_id: conn.id, recommendations });
    }
    if (isSystemSchema(stored.schema_json)) return res.status(400).json({
      error: SYSTEM_DB_MESSAGE, code: 'SYSTEM_DATABASE_NOT_ALLOWED', retryable: false,
    });
    const data = await service.getRecommendations(req.user, conn, stored.schema_json);
    // An in-flight schema refresh/edit/delete must not publish obsolete results.
    const current = await DatabaseConnection.findOne({ where: { id: conn.id, workspace_id: req.user.workspaceId } });
    if (!current) return res.status(404).json({ error: 'Connection not found' });
    const latest = await SchemaCache.findOne({ where: { connection_id: conn.id } });
    if (current.status !== 'CONNECTED' || !latest || service.metadata(latest.schema_json).fingerprint !== data.schema_fingerprint) {
      return res.status(409).json({ error: 'The connection schema changed. Retry suggestions.' });
    }
    return res.json({ connection_id: conn.id, ...data });
  } catch (err) {
    const failure = recommendationFailure(err);
    const requestId = randomUUID();
    logger.warn('Recommendations unavailable', { connectionId: req.dbConnection?.id, requestId, ...failure.diagnostics });
    return res.status(failure.status).json({ error: failure.message, code: failure.code, request_id: requestId });
  }
};
