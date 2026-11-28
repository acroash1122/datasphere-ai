import { lazy, Suspense, useState } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth, homePathFor, PERMISSIONS } from './context/AuthContext';
import Sidebar           from './components/shared/Sidebar';
import ProtectedRoute    from './components/auth/ProtectedRoute';
import LoadingSpinner    from './components/shared/LoadingSpinner';
import LoginPage         from './pages/LoginPage';
import RegisterPage      from './pages/RegisterPage';
import Icon from './components/shared/Icon';
import Drawer from './components/shared/Drawer';

// Signed-in pages are split into their own chunks (Recharts alone is ~400 kB,
// and only the chat + insight pages need it).
const ConnectionPage    = lazy(() => import('./pages/ConnectionPage'));
const SchemaPage        = lazy(() => import('./pages/SchemaPage'));
const ChatPage          = lazy(() => import('./pages/ChatPage'));
const InsightsPage      = lazy(() => import('./pages/InsightsPage'));
const InsightDetailPage = lazy(() => import('./pages/InsightDetailPage'));
const UsersPage         = lazy(() => import('./pages/UsersPage'));
const AuditPage         = lazy(() => import('./pages/AuditPage'));
const AcceptInvitationPage = lazy(() => import('./pages/AcceptInvitationPage'));

// ── Layout wrapper ────────────────────────────────────────────────────────────
function AppLayout({ children }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const { pathname } = useLocation();
  const { workspaceName } = useAuth();
  const section = pathname.startsWith('/schema') ? 'Data schema' : pathname.startsWith('/insights/') ? 'Insight details'
    : ({ '/connections': 'Connections', '/chat': 'AI Chat', '/insights': 'Saved Insights', '/users': 'Users', '/audit': 'Audit Log' }[pathname] || 'Workspace');
  return (
    <div className={`app-shell ${collapsed ? 'is-collapsed' : ''}`}>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <div className="desktop-navigation"><Sidebar collapsed={collapsed} onToggle={() => setCollapsed(v => !v)} /></div>
      {mobileOpen && <Drawer title="Navigation" onClose={() => setMobileOpen(false)} side="left" width="max-w-xs">
        <Sidebar mobile onNavigate={() => setMobileOpen(false)} />
      </Drawer>}
      <header className="app-topbar">
        <button type="button" className="icon-button lg:hidden" aria-label="Open navigation"
          aria-expanded={mobileOpen} aria-haspopup="dialog" onClick={() => setMobileOpen(true)}><Icon name="menu" /></button>
        <p className="flex items-center gap-2 min-w-0 text-sm"><span className="text-muted hidden sm:inline truncate max-w-[240px]" title={workspaceName}>{workspaceName || 'Workspace'}</span><span className="text-dark-500 hidden sm:inline" aria-hidden="true">/</span><span className="font-medium text-dark-200 truncate">{section}</span></p>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-dark-400 whitespace-nowrap"><Icon name="shield" size={15} /><span className="hidden sm:inline">Read-only analytics</span></span>
      </header>
      <main id="main-content" tabIndex={-1} className={`app-main ${pathname === '/chat' ? 'app-main-chat' : ''}`}>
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
      <Route path="/accept-invitation" element={<Suspense fallback={<LoadingSpinner />}><AcceptInvitationPage /></Suspense>} />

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
