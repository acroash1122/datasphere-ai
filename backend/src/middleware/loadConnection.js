const { DatabaseConnection } = require('../models');
const { isUuid }             = require('../utils/uuid');

/**
 * Ownership check for every route that names a connection (plan 1.3).
 *
 * Fetches the connection by id AND the caller's workspace. Soft-deleted rows
 * are excluded (the model is paranoid). Anything not found — another
 * workspace's id, a deleted connection, a malformed id — is a 404, never a 403,
 * so the response does not confirm that the id exists.
 *
 * On success the row is attached as req.dbConnection.
 * (Not req.connection: on Node's IncomingMessage that is an alias of req.socket,
 * and overwriting it would break the request.)
 *
 *   router.get('/:connectionId/schema', loadConnection, ctrl.getSchema)
 *   router.post('/ask', loadConnectionFrom(req => req.body.connection_id), ctrl.ask)
 */
const NOT_FOUND = { error: 'Connection not found' };

function loadConnectionFrom(getId) {
  return async function loadConnection(req, res, next) {
    try {
      const id = getId(req);
      if (!isUuid(id) || !req.user?.workspaceId) {
        return res.status(404).json(NOT_FOUND);
      }
      const conn = await DatabaseConnection.findOne({
        where: { id, workspace_id: req.user.workspaceId },
      });
      if (!conn) return res.status(404).json(NOT_FOUND);
      req.dbConnection = conn;
      next();
    } catch (err) {
      next(err);
    }
  };
}

const loadConnection = loadConnectionFrom(req => req.params.connectionId);

module.exports = loadConnection;
module.exports.loadConnection     = loadConnection;
module.exports.loadConnectionFrom = loadConnectionFrom;
