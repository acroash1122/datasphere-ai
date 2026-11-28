const express               = require('express');
const { body }              = require('express-validator');
const auth                  = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const ctrl                  = require('../controllers/user.controller');
const { NORMALIZE_EMAIL }   = require('../utils/email');
const router                = express.Router();

// All user-management routes require authentication + 'users:manage' (Admin).
// Every handler is scoped to the admin's own workspace.
router.use(auth, requirePermission('users:manage'));

// GET  /api/users/roles     — list available roles for dropdown
router.get('/roles', ctrl.listRoles);

// GET  /api/users           — list all workspace users
router.get('/', ctrl.listUsers);

// POST /api/users           — admin creates a user (joins the admin's workspace)
router.post('/',
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').trim().isEmail().withMessage('Valid email is required')
    .normalizeEmail(NORMALIZE_EMAIL),             // lower-case only (no Gmail dot / +tag stripping)
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  body('role').isIn(['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER']).withMessage('Invalid role'),
  ctrl.createUser
);

// PATCH /api/users/:id/role   — change a user's role
router.patch('/:id/role',
  body('role').isIn(['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER']).withMessage('Invalid role'),
  ctrl.updateRole
);

// PATCH /api/users/:id/status — suspend / activate
router.patch('/:id/status',
  body('status').isIn(['ACTIVE', 'SUSPENDED']).withMessage('Invalid status'),
  ctrl.updateStatus
);

// DELETE /api/users/:id       — remove user
router.delete('/:id', ctrl.deleteUser);

module.exports = router;
