const express        = require('express');
const { body }       = require('express-validator');
const auth           = require('../middleware/auth.middleware');
const { allowRoles } = require('../middleware/rbac.middleware');
const ctrl           = require('../controllers/connection.controller');
const router         = express.Router();

router.use(auth);

// POST /api/connections — ROLE_ADMIN only: configure data sources
router.post('/',
  allowRoles(['ROLE_ADMIN']),
  body('connection_name').trim().notEmpty().withMessage('Connection name is required'),
  body('host').trim().notEmpty().withMessage('Host is required'),
  body('port').isInt({ min: 1, max: 65535 }).withMessage('Port must be between 1 and 65535'),
  body('database_name').trim().notEmpty().withMessage('Database name is required'),
  body('db_username').trim().notEmpty().withMessage('Username is required'),
  body('db_password').notEmpty().withMessage('Password is required'),
  ctrl.createConnection
);

// GET /api/connections — ROLE_ADMIN + ROLE_EDITOR (needed for AI chat dropdown)
router.get('/', allowRoles(['ROLE_ADMIN', 'ROLE_EDITOR']), ctrl.getConnections);

// GET /api/connections/:id/schema — ROLE_ADMIN + ROLE_EDITOR
router.get('/:id/schema', allowRoles(['ROLE_ADMIN', 'ROLE_EDITOR']), ctrl.getSchema);

module.exports = router;
