const express        = require('express');
const { body }       = require('express-validator');
const auth           = require('../middleware/auth.middleware');
const { allowRoles } = require('../middleware/rbac.middleware');
const ctrl           = require('../controllers/query.controller');
const router         = express.Router();

router.use(auth);

// POST /api/query/run — ROLE_ADMIN + ROLE_EDITOR (ROLE_VIEWER is read-only)
router.post('/run',
  allowRoles(['ROLE_ADMIN', 'ROLE_EDITOR']),
  body('user_prompt').trim().notEmpty().withMessage('Question cannot be empty'),
  body('connection_id').isUUID().withMessage('Valid connection_id required'),
  ctrl.runQuery
);

module.exports = router;
