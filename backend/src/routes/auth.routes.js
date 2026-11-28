const express    = require('express');
const { body }   = require('express-validator');
const controller = require('../controllers/auth.controller');
const { authLimiter }     = require('../middleware/rateLimits');
const { NORMALIZE_EMAIL } = require('../utils/email');
const router     = express.Router();
const invitations = require('../controllers/invitation.controller');
const { invitationPublicLimiter } = require('../middleware/rateLimits');

// Tokens travel in POST bodies, never URL parameters. Inspect never consumes them.
router.post('/invitations/inspect', invitationPublicLimiter,
  body('token').isString().bail().matches(/^[A-Za-z0-9_-]{43}$/).withMessage('Invalid invitation link'), invitations.inspect);
router.post('/invitations/accept', invitationPublicLimiter,
  body('token').isString().bail().matches(/^[A-Za-z0-9_-]{43}$/).withMessage('Invalid invitation link'),
  body('password').isString().bail().isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
    .custom(password => Buffer.byteLength(password, 'utf8') <= 72).withMessage('Password must be at most 72 UTF-8 bytes'),
  invitations.accept);

// (GET /api/auth/user-count was removed — it leaked how many accounts exist.)

// Emails are trimmed and lower-cased only (no Gmail dot / +tag stripping)
const emailRule = () => body('email').trim().isEmail().withMessage('Valid email is required')
  .normalizeEmail(NORMALIZE_EMAIL);

// POST /api/auth/register — public self-registration: creates a new workspace,
// the registrant becomes its ROLE_ADMIN
router.post('/register',
  authLimiter,
  body('name').trim().notEmpty().withMessage('Name is required')
    .isLength({ max: 200 }).withMessage('Name must be at most 200 characters'),
  emailRule(),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  controller.register
);

// POST /api/auth/login — per IP + email rate limit, then the per-account lockout
router.post('/login',
  authLimiter,
  emailRule(),
  body('password').notEmpty().withMessage('Password is required'),
  controller.login
);

module.exports = router;
