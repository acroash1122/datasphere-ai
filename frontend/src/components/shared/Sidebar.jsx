import { Fragment } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, ROLES, PERMISSIONS } from '../../context/AuthContext';
import { ROLE_LABELS } from '../../lib/roleLabels';
import Icon from './Icon';
import GoogleSignIn from '../auth/GoogleSignIn';

export const ROLE_BADGE = {
  [ROLES.ADMIN]: { label: ROLE_LABELS.ROLE_ADMIN, cls: 'text-amber-300 bg-amber-500/10 border-amber-500/20' },
  [ROLES.EDITOR]: { label: ROLE_LABELS.ROLE_EDITOR, cls: 'text-primary-300 bg-primary-500/10 border-primary-500/20' },
  [ROLES.VIEWER]: { label: ROLE_LABELS.ROLE_VIEWER, cls: 'text-dark-300 bg-dark-700/50 border-dark-600' },
};
const NAV = [
  { to: '/connections', label: 'Connections', icon: 'database', permission: PERMISSIONS.CONNECTIONS_VIEW },
  { to: '/chat', label: 'AI Chat', icon: 'chat', permission: PERMISSIONS.QUERY_ASK },
  { to: '/insights', label: 'Dashboard', icon: 'chart', permission: PERMISSIONS.INSIGHTS_VIEW },
  { to: '/users', label: 'Users', icon: 'users', permission: PERMISSIONS.USERS_MANAGE },
  { to: '/audit', label: 'Audit Log', icon: 'shield', permission: PERMISSIONS.AUDIT_VIEW },
];

export default function Sidebar({ collapsed = false, onToggle, mobile = false, onNavigate }) {
  const { user, logout, can, workspaceName } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const handleLogout = () => { logout(); navigate('/login'); onNavigate?.(); };
  const visible = NAV.filter(item => can(item.permission));
  const badge = ROLE_BADGE[user?.role] || ROLE_BADGE[ROLES.VIEWER];
  return <aside className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''} ${mobile ? 'sidebar-mobile' : ''}`} aria-label="Workspace sidebar">
    <div className="sidebar-brand">
      <span className="brand-mark"><Icon name="database" size={20} /></span>
      {!collapsed && <div className="min-w-0"><p className="text-sm font-semibold tracking-tight text-dark-100">DataSphere AI</p><p className="text-[10px] text-muted">Analytics workspace</p></div>}
    </div>
    <div className={`sidebar-workspace ${collapsed ? 'sr-only' : ''}`}>
      <p className="eyebrow">Workspace</p>
      <p className="text-xs text-dark-200 font-medium truncate mt-1" title={workspaceName} data-testid="workspace-name">{workspaceName || 'Your workspace'}</p>
    </div>
    <nav className="sidebar-nav" aria-label="Main">
      {visible.map((item, index) => {
        const active = pathname === item.to || pathname.startsWith(`${item.to}/`)
          || (item.to === '/connections' && pathname.startsWith('/schema/'));
        return <Fragment key={item.to}>
          {!collapsed && index === 0 && <span className="nav-group-label">Explore</span>}
          {!collapsed && item.to === '/users' && <span className="nav-group-label nav-group-label-manage">Administration</span>}
          <Link to={item.to} onClick={onNavigate} title={collapsed ? item.label : undefined}
            aria-current={active ? (pathname === item.to ? 'page' : 'location') : undefined}
            className={`sidebar-link ${active ? 'sidebar-link-active' : ''}`}>
            <Icon name={item.icon} size={18} /><span className={collapsed ? 'sr-only' : ''}>{item.label}</span>
          </Link>
        </Fragment>;
      })}
    </nav>
    <div className="sidebar-footer">
      <div className="sidebar-account">
        <span className="user-avatar" title={collapsed ? user?.name : undefined}>{user?.name?.charAt(0)?.toUpperCase() || 'U'}</span>
        <div className={collapsed ? 'sr-only' : 'min-w-0 flex-1'}>
          <p className="text-xs font-medium text-dark-200 truncate" title={user?.name}>{user?.name}</p>
          <p className="text-[11px] text-muted truncate" title={user?.email}>{user?.email}</p>
        </div>
        <button onClick={handleLogout} className="icon-button !w-8 !h-8" title="Sign Out" aria-label="Sign Out"><Icon name="logout" size={16} /></button>
      </div>
      <span className={`text-[11px] text-muted px-1 ${collapsed ? 'sr-only' : ''}`} data-testid="role-badge">{badge.label}</span>
      {!collapsed && <GoogleSignIn link />}
      {!mobile && onToggle && <button type="button" onClick={onToggle} className="sidebar-collapse" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!collapsed}>
        <Icon name={collapsed ? 'expand' : 'collapse'} size={16} />{!collapsed && <span>Collapse navigation</span>}
      </button>}
    </div>
  </aside>;
}
