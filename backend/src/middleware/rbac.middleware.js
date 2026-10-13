/**
 * Role-based access control middleware factory.
 *
 * Usage:
 *   router.post('/connections', auth, allowRoles(['ROLE_ADMIN']),         ctrl.create)
 *   router.post('/query/run',   auth, allowRoles(['ROLE_ADMIN','ROLE_EDITOR']), ctrl.run)
 *
 * JWT / req.user.role carries the canonical role string set by auth.middleware.js.
 */
const allowRoles = (roles = []) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({
      error: `Access denied. '${req.user?.role || 'unknown'}' is not authorised for this action.`,
    });
  }
  next();
};

module.exports = { allowRoles };
