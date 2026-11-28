const express               = require('express');
const { body }              = require('express-validator');
const auth                  = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const loadConnection        = require('../middleware/loadConnection');
const ctrl                  = require('../controllers/connection.controller');
const router                = express.Router();

router.use(auth);

// Suggestions are part of asking questions; the same roles and workspace boundary apply.
router.get('/:connectionId/recommendations', requirePermission('query:ask'), loadConnection,
  require('../controllers/recommendation.controller').getRecommendations);

// Shared body rules for create (POST) and edit (PUT)
const connectionBody = (passwordRequired) => [
  body('connection_name').trim().notEmpty().withMessage('Connection name is required'),
  body('host').trim().notEmpty().withMessage('Host is required'),
  body('port').isInt({ min: 1, max: 65535 }).withMessage('Port must be between 1 and 65535'),
  body('database_name').trim().notEmpty().withMessage('Database name is required'),
  body('db_username').trim().notEmpty().withMessage('Username is required'),
  passwordRequired
    ? body('db_password').isString().notEmpty().withMessage('Password is required')
    : body('db_password').optional({ values: 'falsy' }).isString().withMessage('Password must be a string'),
  body('ssl').optional({ values: 'null' }).isBoolean().withMessage('ssl must be true or false').toBoolean(),
];

// GET /api/connections — every role (AI chat dropdown, schema viewer)
router.get('/', requirePermission('connections:view'), ctrl.getConnections);

// POST /api/connections — Admin only: configure data sources
router.post('/',
  requirePermission('connections:manage'),
  connectionBody(true),
  ctrl.createConnection
);

// PUT /api/connections/:connectionId — Admin only: edit (re-tested before saving)
router.put('/:connectionId',
  requirePermission('connections:manage'),
  loadConnection,
  connectionBody(false),
  ctrl.updateConnection
);

// DELETE /api/connections/:connectionId — Admin only: soft delete
router.delete('/:connectionId',
  requirePermission('connections:manage'),
  loadConnection,
  ctrl.deleteConnection
);

// GET /api/connections/:connectionId/schema — every role
router.get('/:connectionId/schema',
  requirePermission('connections:view'),
  loadConnection,
  ctrl.getSchema
);

// POST /api/connections/:connectionId/refresh — Admin + Editor
router.post('/:connectionId/refresh',
  requirePermission('schema:refresh'),
  loadConnection,
  ctrl.refreshSchema
);

module.exports = router;
