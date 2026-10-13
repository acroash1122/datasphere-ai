/**
 * Role → permission matrix (API_CONTRACT.md §1 — a fixed decision).
 *
 * Routes never name roles directly; they ask for a permission with
 * requirePermission('<key>') (middleware/rbac.middleware.js). Changing who may
 * do what is a one-line change here.
 */
const ROLES = Object.freeze(['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER']);

const PERMISSIONS = Object.freeze({
  'users:manage':       ['ROLE_ADMIN'],
  'connections:manage': ['ROLE_ADMIN'],                              // create / edit / delete
  'connections:view':   ['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'], // list + schema
  'schema:refresh':     ['ROLE_ADMIN', 'ROLE_EDITOR'],
  'query:ask':          ['ROLE_ADMIN', 'ROLE_EDITOR'],                // ask, rerun from chat
  'insights:pin':       ['ROLE_ADMIN', 'ROLE_EDITOR'],
  'insights:view':      ['ROLE_ADMIN', 'ROLE_EDITOR', 'ROLE_VIEWER'], // incl. rerun of a pinned insight
  'audit:view':         ['ROLE_ADMIN'],
});

function hasPermission(role, permission) {
  const allowed = PERMISSIONS[permission];
  return Array.isArray(allowed) && allowed.includes(role);
}

// Every permission a role holds (handy for the frontend / debugging).
function permissionsFor(role) {
  return Object.keys(PERMISSIONS).filter(p => PERMISSIONS[p].includes(role));
}

module.exports = { ROLES, PERMISSIONS, hasPermission, permissionsFor };
