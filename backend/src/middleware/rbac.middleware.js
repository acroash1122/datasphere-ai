const { PERMISSIONS, hasPermission } = require('../config/permissions');

/**
 * Permission-based access control (API_CONTRACT.md §1).
 *
 * Usage:
 *   router.post('/connections', auth, requirePermission('connections:manage'), ctrl.create)
 *   router.post('/ask',         auth, requirePermission('query:ask'),          ctrl.ask)
 *
 * req.user.role is the live role set by auth.middleware.js. An unknown
 * permission key is a programming error, so it throws when the route is defined.
 */
const requirePermission = (permission) => {
  if (!Object.prototype.hasOwnProperty.call(PERMISSIONS, permission)) {
    throw new Error(`Unknown permission '${permission}'. Add it to config/permissions.js.`);
  }
  return (req, res, next) => {
    if (!req.user || !hasPermission(req.user.role, permission)) {
      return res.status(403).json({
        error: `Access denied. '${req.user?.role || 'unknown'}' does not have the '${permission}' permission.`,
      });
    }
    next();
  };
};

/**
 * Legacy role-list middleware. Kept exported for compatibility only —
 * routes use requirePermission() instead.
 */
const allowRoles = (roles = []) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({
      error: `Access denied. '${req.user?.role || 'unknown'}' is not authorised for this action.`,
    });
  }
  next();
};

module.exports = { requirePermission, allowRoles };
