const bcrypt              = require('bcryptjs');
const jwt                 = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const User                = require('../models/User');
const Role                = require('../models/Role');

// ── JWT helper ────────────────────────────────────────────────────────────────
function issueToken(user, roleName) {
  return jwt.sign(
    { user_id: user.id, email: user.email, role: roleName },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRY || '60m' }
  );
}

function safeUser(user, roleName) {
  return { id: user.id, name: user.name, email: user.email, role: roleName };
}

// ── POST /api/auth/register ───────────────────────────────────────────────────
// Public self-registration. Role is always ROLE_VIEWER EXCEPT for the very
// first user, who becomes ROLE_ADMIN (bootstrap).
// Normal users CANNOT select a role during signup.
exports.register = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { name, email, password } = req.body;

    const existing = await User.findOne({ where: { email } });
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const password_hash = await bcrypt.hash(password, 12);

    // First user ever → ROLE_ADMIN; all others → ROLE_VIEWER
    const userCount   = await User.count();
    const targetRole  = userCount === 0 ? 'ROLE_ADMIN' : 'ROLE_VIEWER';
    const roleRecord  = await Role.findOne({ where: { role_name: targetRole } });

    if (!roleRecord) {
      return res.status(500).json({ error: 'Role configuration missing. Contact support.' });
    }

    const user = await User.create({ name, email, password_hash, role_id: roleRecord.id });

    const token = issueToken(user, roleRecord.role_name);
    return res.status(201).json({
      message: 'Account created successfully.',
      token,
      user:    safeUser(user, roleRecord.role_name),
    });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Internal server error during registration.' });
  }
};

// ── POST /api/auth/login ──────────────────────────────────────────────────────
exports.login = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(422).json({ error: errors.array()[0].msg });
  }
  try {
    const { email, password } = req.body;

    const user = await User.findOne({
      where: { email },
      include: [{ model: Role, as: 'Role', attributes: ['role_name'] }],
    });

    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (user.status === 'SUSPENDED') {
      return res.status(403).json({ error: 'Your account has been suspended. Contact your Administrator.' });
    }
    if (user.locked_until && user.locked_until > new Date()) {
      const mins = Math.ceil((user.locked_until - Date.now()) / 60000);
      return res.status(423).json({ error: `Account locked. Try again in ${mins} minute(s).` });
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      const attempts     = user.login_attempts + 1;
      const locked_until = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
      await user.update({ login_attempts: attempts, locked_until });
      const remaining = Math.max(0, 5 - attempts);
      return res.status(401).json({
        error: `Invalid password. ${remaining} attempt(s) remaining before lockout.`,
      });
    }

    await user.update({ login_attempts: 0, locked_until: null });

    const roleName = user.Role?.role_name || 'ROLE_VIEWER';
    const token    = issueToken(user, roleName);

    return res.status(200).json({
      token,
      user: safeUser(user, roleName),
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Internal server error during login.' });
  }
};
