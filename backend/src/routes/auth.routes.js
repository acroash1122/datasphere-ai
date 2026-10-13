const express    = require('express');
const { body }   = require('express-validator');
const controller = require('../controllers/auth.controller');
const router     = express.Router();

// (GET /api/auth/user-count was removed — it leaked how many accounts exist.)

// POST /api/auth/register — public self-registration: creates a new workspace,
// the registrant becomes its ROLE_ADMIN
router.post('/register',
  body('name').trim().notEmpty().withMessage('Name is required')
    .isLength({ max: 200 }).withMessage('Name must be at most 200 characters'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  controller.register
);

// POST /api/auth/login
router.post('/login',
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').notEmpty().withMessage('Password is required'),
  controller.login
);

module.exports = router;
