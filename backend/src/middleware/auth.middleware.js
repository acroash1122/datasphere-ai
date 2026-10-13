const jwt  = require('jsonwebtoken');
const User = require('../models/User');
const Role = require('../models/Role');

/**
 * Verifies the Bearer JWT and attaches req.user = { id, email, role, status }.
 * Performs a live DB lookup on every request so that:
 *   - Suspended accounts are blocked immediately (not after JWT expiry)
 *   - Role changes take effect without requiring re-login
 */
module.exports = async function authMiddleware(req, res, next) {
  const header = req.headers['authorization'];
  const token  = header && header.split(' ')[1];   // 'Bearer <token>'

  if (!token) {
    return res.status(401).json({ error: 'No token provided. Please log in.' });
  }

  // 1. Verify JWT signature / expiry
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }
    return res.status(401).json({ error: 'Invalid token.' });
  }

  // 2. Live DB lookup — ensures suspended users & role changes are enforced instantly
  const user = await User.findByPk(decoded.user_id, {
    include: [{ model: Role, as: 'Role', attributes: ['role_name'] }],
  });

  if (!user) {
    return res.status(401).json({ error: 'Account not found.' });
  }
  if (user.status === 'SUSPENDED') {
    return res.status(403).json({ error: 'Your account has been suspended. Contact your Administrator.' });
  }

  // 3. Attach a clean user object used by rbac middleware and controllers
  req.user = {
    id:    user.id,
    email: user.email,
    role:  user.Role ? user.Role.role_name : decoded.role,  // fallback to JWT claim
    name:  user.name,
  };

  next();
};
