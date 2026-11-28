const router = require('express').Router();
const { body } = require('express-validator');
const auth = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/rbac.middleware');
const { invitationAdminLimiter } = require('../middleware/rateLimits');
const { NORMALIZE_EMAIL } = require('../utils/email');
const { ROLES } = require('../config/permissions');
const ctrl = require('../controllers/invitation.controller');
router.use(auth, requirePermission('users:manage'));
router.get('/', ctrl.list);
router.post('/', invitationAdminLimiter,
  body('name').isString().bail().trim().notEmpty().withMessage('Name is required')
    .isLength({ max: 200 }).withMessage('Name must be at most 200 characters').matches(/^[^\r\n]+$/).withMessage('Name must be on one line'),
  body('email').isString().bail().trim().isLength({ max: 255 }).isEmail().withMessage('Valid email is required').normalizeEmail(NORMALIZE_EMAIL),
  body('role').isIn(ROLES).withMessage('Invalid role'), ctrl.create);
router.post('/:id/resend', invitationAdminLimiter, ctrl.resend);
router.post('/:id/revoke', invitationAdminLimiter, ctrl.revoke);
module.exports = router;
