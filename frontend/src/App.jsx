import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth, homePathFor, PERMISSIONS } from './context/AuthContext';
import Sidebar           from './components/shared/Sidebar';
import ProtectedRoute    from './components/auth/ProtectedRoute';
import LoadingSpinner    from './components/shared/LoadingSpinner';
import LoginPage         from './pages/LoginPage';
import RegisterPage      from './pages/RegisterPage';

// Signed-in pages are split into their own chunks (Recharts alone is ~400 kB,
// and only the chat + insight pages need it).
const ConnectionPage    = lazy(() => import('./pages/ConnectionPage'));
const SchemaPage        = lazy(() => import('./pages/SchemaPage'));
const ChatPage          = lazy(() => import('./pages/ChatPage'));
const InsightsPage      = lazy(() => import('./pages/InsightsPage'));
const InsightDetailPage = lazy(() => import('./pages/InsightDetailPage'));
const UsersPage         = lazy(() => import('./pages/UsersPage'));
const AuditPage         = lazy(() => import('./pages/AuditPage'));

// ── Layout wrapper ────────────────────────────────────────────────────────────
function AppLayout({ children }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 min-w-0">
        <Suspense fallback={<div className="flex items-center justify-center h-96"><LoadingSpinner size="lg" /></div>}>
          {children}
        </Suspense>
      </main>
    </div>
  );
}

// ── Post-login redirect ───────────────────────────────────────────────────────
// admin → /connections, editor → /chat, viewer → /insights
function HomeRedirect() {
  const { isAuthenticated, user } = useAuth();
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Navigate to={homePathFor(user?.role)} replace />;
}

// Protected page inside the app shell, gated by one permission (API_CONTRACT §1)
const guarded = (permission, page) => (
  <ProtectedRoute requiredPermission={permission}>
    <AppLayout>{page}</AppLayout>
  </ProtectedRoute>
);

// ── App ───────────────────────────────────────────────────────────────────────
export default function App() {
  return (
    <Routes>
      {/* ── Public ────────────────────────────────────────────────────────── */}
      <Route path="/"         element={<HomeRedirect />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/login"    element={<LoginPage />} />

      {/* ── Connections + schema (every role can view) ─────────────────────── */}
      <Route path="/connections" element={guarded(PERMISSIONS.CONNECTIONS_VIEW, <ConnectionPage />)} />
      <Route path="/schema/:id"  element={guarded(PERMISSIONS.CONNECTIONS_VIEW, <SchemaPage />)} />

      {/* ── AI chat (Admin + Editor) ──────────────────────────────────────── */}
      <Route path="/chat" element={guarded(PERMISSIONS.QUERY_ASK, <ChatPage />)} />

      {/* ── Saved Insights (every role) ───────────────────────────────────── */}
      <Route path="/insights"     element={guarded(PERMISSIONS.INSIGHTS_VIEW, <InsightsPage />)} />
      <Route path="/insights/:id" element={guarded(PERMISSIONS.INSIGHTS_VIEW, <InsightDetailPage />)} />

      {/* ── Admin only ────────────────────────────────────────────────────── */}
      <Route path="/users" element={guarded(PERMISSIONS.USERS_MANAGE, <UsersPage />)} />
      <Route path="/audit" element={guarded(PERMISSIONS.AUDIT_VIEW,   <AuditPage />)} />

      {/* ── Legacy: the old "Dashboards coming soon" page ─────────────────── */}
      <Route path="/dashboard" element={<Navigate to="/insights" replace />} />

      {/* ── Catch-all ─────────────────────────────────────────────────────── */}
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
