const express    = require('express');
const { body }   = require('express-validator');
const controller = require('../controllers/auth.controller');
const User       = require('../models/User');
const router     = express.Router();

// GET /api/auth/user-count — public, used by register page to preview role assignment
router.get('/user-count', async (req, res) => {
  try {
    const count = await User.count();
    res.json({ count });
  } catch {
    res.json({ count: 1 });
  }
});

// POST /api/auth/register — public self-registration (role always ROLE_VIEWER except first user)
router.post('/register',
  body('name').trim().notEmpty().withMessage('Name is required'),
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
