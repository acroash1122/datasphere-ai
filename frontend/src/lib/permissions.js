// ═══════════════════════════════════════════════════════════
// Role → permission matrix (mirror of API_CONTRACT §1)
// ═══════════════════════════════════════════════════════════
// The backend enforces this with requirePermission(); the frontend only
// uses it to hide controls the user cannot use. Keep both in sync.

export const ROLE_ADMIN  = 'ROLE_ADMIN';
export const ROLE_EDITOR = 'ROLE_EDITOR';
export const ROLE_VIEWER = 'ROLE_VIEWER';

export const PERMISSIONS = Object.freeze({
  USERS_MANAGE:       'users:manage',
  CONNECTIONS_MANAGE: 'connections:manage',
  CONNECTIONS_VIEW:   'connections:view',
  SCHEMA_REFRESH:     'schema:refresh',
  QUERY_ASK:          'query:ask',
  INSIGHTS_PIN:       'insights:pin',
  INSIGHTS_VIEW:      'insights:view',
  AUDIT_VIEW:         'audit:view',
});

const P = PERMISSIONS;

export const ROLE_PERMISSIONS = Object.freeze({
  [ROLE_ADMIN]: Object.freeze([
    P.USERS_MANAGE, P.CONNECTIONS_MANAGE, P.CONNECTIONS_VIEW, P.SCHEMA_REFRESH,
    P.QUERY_ASK, P.INSIGHTS_PIN, P.INSIGHTS_VIEW, P.AUDIT_VIEW,
  ]),
  [ROLE_EDITOR]: Object.freeze([
    P.CONNECTIONS_VIEW, P.SCHEMA_REFRESH, P.QUERY_ASK, P.INSIGHTS_PIN, P.INSIGHTS_VIEW,
  ]),
  [ROLE_VIEWER]: Object.freeze([
    P.CONNECTIONS_VIEW, P.INSIGHTS_VIEW,
  ]),
});

// can('ROLE_EDITOR', 'query:ask') → true. Unknown roles get nothing.
export function can(role, permission) {
  return (ROLE_PERMISSIONS[role] || []).includes(permission);
}
