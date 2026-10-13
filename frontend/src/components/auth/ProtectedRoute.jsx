import { Navigate } from 'react-router-dom';
import { useAuth, ROLES }   from '../../context/AuthContext';

/**
 * requiredRole — one of 'ROLE_ADMIN' | 'ROLE_EDITOR' | 'ROLE_VIEWER'
 * Unauthenticated → /login
 * Insufficient role → /dashboard (or /login for viewer route)
 */
export default function ProtectedRoute({ children, requiredRole }) {
  const { isAuthenticated, hasMinRole } = useAuth();

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (requiredRole && !hasMinRole(requiredRole)) {
    const fallback = requiredRole === ROLES.VIEWER ? '/login' : '/dashboard';
    return <Navigate to={fallback} replace />;
  }

  return children;
}
