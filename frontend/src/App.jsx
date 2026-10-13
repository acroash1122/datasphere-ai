import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth, ROLES }           from './context/AuthContext';
import Sidebar          from './components/shared/Sidebar';
import ProtectedRoute   from './components/auth/ProtectedRoute';
import LoginPage        from './pages/LoginPage';
import RegisterPage     from './pages/RegisterPage';
import ConnectionPage   from './pages/ConnectionPage';
import SchemaPage       from './pages/SchemaPage';
import ChatPage         from './pages/ChatPage';
import UsersPage        from './pages/UsersPage';

// ── Layout wrapper ────────────────────────────────────────────────────────────
function AppLayout({ children }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="flex-1 ml-64 p-8">{children}</main>
    </div>
  );
}

// ── Viewer landing ────────────────────────────────────────────────────────────
function ViewerDashboard() {
  return (
    <div className="flex flex-col items-center justify-center h-[60vh] text-center">
      <div className="text-6xl mb-6">📊</div>
      <h2 className="text-2xl font-bold text-dark-100 mb-3">Dashboards Coming Soon</h2>
      <p className="text-dark-400 max-w-md">
        Your dashboards and AI-generated reports will appear here in Phase 2.
        Contact your Administrator to request Editor access for AI querying.
      </p>
    </div>
  );
}

// ── Post-login redirect ───────────────────────────────────────────────────────
function HomeRedirect() {
  const { isAuthenticated, isAdmin, isEditor } = useAuth();
  if (!isAuthenticated) return <Navigate to="/login"      replace />;
  if (isAdmin())        return <Navigate to="/connections" replace />;
  if (isEditor())       return <Navigate to="/chat"        replace />;
  return                       <Navigate to="/dashboard"  replace />;
}

// ── App ───────────────────────────────────────────────────────────────────────
export default function App() {
  return (
    <Routes>
      {/* ── Public ────────────────────────────────────────────────────────── */}
      <Route path="/"         element={<Navigate to="/login" replace />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/login"    element={<LoginPage />} />

      {/* ── ROLE_ADMIN only ────────────────────────────────────────────────── */}
      <Route path="/connections" element={
        <ProtectedRoute requiredRole={ROLES.ADMIN}>
          <AppLayout><ConnectionPage /></AppLayout>
        </ProtectedRoute>
      } />
      <Route path="/users" element={
        <ProtectedRoute requiredRole={ROLES.ADMIN}>
          <AppLayout><UsersPage /></AppLayout>
        </ProtectedRoute>
      } />

      {/* ── ROLE_EDITOR+ ──────────────────────────────────────────────────── */}
      <Route path="/schema/:id" element={
        <ProtectedRoute requiredRole={ROLES.EDITOR}>
          <AppLayout><SchemaPage /></AppLayout>
        </ProtectedRoute>
      } />
      <Route path="/chat" element={
        <ProtectedRoute requiredRole={ROLES.EDITOR}>
          <AppLayout><ChatPage /></AppLayout>
        </ProtectedRoute>
      } />

      {/* ── ROLE_VIEWER+ (all authenticated) ─────────────────────────────── */}
      <Route path="/dashboard" element={
        <ProtectedRoute requiredRole={ROLES.VIEWER}>
          <AppLayout><ViewerDashboard /></AppLayout>
        </ProtectedRoute>
      } />

      {/* ── Catch-all ─────────────────────────────────────────────────────── */}
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
