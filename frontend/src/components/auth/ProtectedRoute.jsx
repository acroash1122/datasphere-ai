import { Navigate, useLocation } from 'react-router-dom';
import { useAuth, homePathFor } from '../../context/AuthContext';

/**
 * requiredPermission — a permission key from lib/permissions.js (e.g. 'query:ask')
 * requiredRole       — legacy: 'ROLE_ADMIN' | 'ROLE_EDITOR' | 'ROLE_VIEWER' (minimum role)
 * Unauthenticated → /login
 * Not allowed     → the user's own home page (admin /connections, editor /chat, viewer /insights)
 */
export default function ProtectedRoute({ children, requiredPermission, requiredRole }) {
  const { isAuthenticated, hasMinRole, can, user } = useAuth();
  const location = useLocation();

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  const allowed =
    (!requiredPermission || can(requiredPermission)) &&
    (!requiredRole || hasMinRole(requiredRole));

  if (!allowed) {
    const home = homePathFor(user?.role);
    // Never redirect to the page we are already on (unknown role → no loop)
    if (home !== location.pathname) return <Navigate to={home} replace />;
    return (
      <div className="min-h-screen flex items-center justify-center text-center px-4">
        <p className="text-dark-400">Your account has no access to this page. Contact your workspace Administrator.</p>
      </div>
    );
  }

  return children;
}
