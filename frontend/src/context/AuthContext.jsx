import { clearStoredSession, sessionStorageForRead } from '../lib/authStorage';
import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { can as roleCan, PERMISSIONS } from '../lib/permissions';

const AuthContext = createContext(null);

// Canonical role constants — match backend ROLE_ prefix
export const ROLES = {
  ADMIN:  'ROLE_ADMIN',
  EDITOR: 'ROLE_EDITOR',
  VIEWER: 'ROLE_VIEWER',
};

export { PERMISSIONS };

// Hierarchy for hasMinRole checks (kept for requiredRole compatibility)
const ROLE_LEVEL = {
  ROLE_ADMIN:  3,
  ROLE_EDITOR: 2,
  ROLE_VIEWER: 1,
};

// Post-login landing page per role
const ROLE_HOME = {
  ROLE_ADMIN:  '/connections',
  ROLE_EDITOR: '/chat',
  ROLE_VIEWER: '/insights',
};
export const homePathFor = (role) => ROLE_HOME[role] || '/insights';

// True when the JWT's exp claim is in the past (60 min tokens). A token we
// cannot decode is left for the server to judge.
function isTokenExpired(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now();
  } catch {
    return false;
  }
}

function readStoredSession() {
  const storage = sessionStorageForRead();
  const token = storage.getItem('ds_token');
  const saved = storage.getItem('ds_user');
  if (!token || !saved || isTokenExpired(token)) return { token: null, user: null };
  try {
    return { token, user: JSON.parse(saved) };
  } catch {
    return { token: null, user: null };
  }
}

export function AuthProvider({ children }) {
  // Read synchronously so protected routes don't bounce to /login on refresh
  const [session, setSession] = useState(readStoredSession);
  const { user, token } = session;

  // Clear leftovers of an expired / corrupt session
  useEffect(() => {
    if (!token) {
      clearStoredSession();
    }
  }, [token]);

  const login = (userData, jwtToken, remember = false) => {
    clearStoredSession();
    const storage = remember ? localStorage : sessionStorage;
    storage.setItem('ds_token', jwtToken);
    storage.setItem('ds_user', JSON.stringify(userData));
    setSession({ user: userData, token: jwtToken });
  };

  const logout = () => {
    clearStoredSession();
    setSession({ user: null, token: null });
  };

  // True if the logged-in user meets or exceeds the required role level
  const hasMinRole = (requiredRole) => {
    const userLevel     = ROLE_LEVEL[user?.role] || 0;
    const requiredLevel = ROLE_LEVEL[requiredRole] || 999;
    return userLevel >= requiredLevel;
  };

  // Permission check against the contract's role matrix (lib/permissions.js).
  // UI only — the backend enforces the same matrix with requirePermission().
  const can = useCallback((permission) => roleCan(user?.role, permission), [user?.role]);

  const isAdmin  = () => user?.role === ROLES.ADMIN;
  const isEditor = () => hasMinRole(ROLES.EDITOR);   // ADMIN also passes EDITOR checks
  const isViewer = () => !!user;                     // any authenticated user is at least VIEWER

  return (
    <AuthContext.Provider value={{
      user, token, login, logout,
      isAuthenticated: !!token && !!user,
      workspaceName: user?.workspace_name || '',
      hasMinRole, can, isAdmin, isEditor, isViewer,
      ROLES,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
