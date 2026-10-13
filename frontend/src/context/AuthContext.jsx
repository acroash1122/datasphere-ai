import React, { createContext, useContext, useState, useEffect } from 'react';

const AuthContext = createContext(null);

// Canonical role constants — match backend ROLE_ prefix
export const ROLES = {
  ADMIN:  'ROLE_ADMIN',
  EDITOR: 'ROLE_EDITOR',
  VIEWER: 'ROLE_VIEWER',
};

// Hierarchy for hasMinRole checks
const ROLE_LEVEL = {
  ROLE_ADMIN:  3,
  ROLE_EDITOR: 2,
  ROLE_VIEWER: 1,
};

export function AuthProvider({ children }) {
  const [user,  setUser]  = useState(null);
  const [token, setToken] = useState(localStorage.getItem('ds_token'));

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }

    const saved = localStorage.getItem('ds_user');
    if (!saved) {
      setToken(null);
      localStorage.removeItem('ds_token');
      return;
    }

    try {
      setUser(JSON.parse(saved));
    } catch {
      setUser(null);
      setToken(null);
      localStorage.removeItem('ds_token');
      localStorage.removeItem('ds_user');
    }
  }, [token]);

  const login = (userData, jwtToken) => {
    setUser(userData);
    setToken(jwtToken);
    localStorage.setItem('ds_token', jwtToken);
    localStorage.setItem('ds_user',  JSON.stringify(userData));
  };

  const logout = () => {
    setUser(null);
    setToken(null);
    localStorage.removeItem('ds_token');
    localStorage.removeItem('ds_user');
  };

  // True if the logged-in user meets or exceeds the required role level
  const hasMinRole = (requiredRole) => {
    const userLevel     = ROLE_LEVEL[user?.role] || 0;
    const requiredLevel = ROLE_LEVEL[requiredRole] || 999;
    return userLevel >= requiredLevel;
  };

  const isAdmin  = () => user?.role === ROLES.ADMIN;
  const isEditor = () => hasMinRole(ROLES.EDITOR);   // ADMIN also passes EDITOR checks
  const isViewer = () => !!user;                     // any authenticated user is at least VIEWER

  return (
    <AuthContext.Provider value={{
      user, token, login, logout,
      isAuthenticated: !!token && !!user,
      hasMinRole, isAdmin, isEditor, isViewer,
      ROLES,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
