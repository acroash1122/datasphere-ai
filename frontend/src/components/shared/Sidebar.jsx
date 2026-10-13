import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth, ROLES, PERMISSIONS } from '../../context/AuthContext';

export const ROLE_BADGE = {
  [ROLES.ADMIN]:  { label: 'Administrator', cls: 'text-amber-400   bg-amber-500/10   border-amber-500/20'   },
  [ROLES.EDITOR]: { label: 'Editor',        cls: 'text-primary-400 bg-primary-500/10 border-primary-500/20' },
  [ROLES.VIEWER]: { label: 'Viewer',        cls: 'text-dark-300   bg-dark-700/50    border-dark-600'       },
};

// Nav items keyed by the permission needed to see them (API_CONTRACT §1)
const NAV = [
  { to: '/connections', label: 'Connections',    icon: '🔗', permission: PERMISSIONS.CONNECTIONS_VIEW },
  { to: '/chat',        label: 'AI Chat',        icon: '💬', permission: PERMISSIONS.QUERY_ASK        },
  { to: '/insights',    label: 'Saved Insights', icon: '📌', permission: PERMISSIONS.INSIGHTS_VIEW    },
  { to: '/users',       label: 'Users',          icon: '👥', permission: PERMISSIONS.USERS_MANAGE     },
  { to: '/audit',       label: 'Audit Log',      icon: '🔒', permission: PERMISSIONS.AUDIT_VIEW       },
];

export default function Sidebar() {
  const { user, logout, can, workspaceName } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => { logout(); navigate('/login'); };

  const visible = NAV.filter(item => can(item.permission));
  const badge   = ROLE_BADGE[user?.role] || ROLE_BADGE[ROLES.VIEWER];

  return (
    <aside className="fixed left-0 top-0 h-screen w-64 bg-dark-900/95 backdrop-blur-xl
                      border-r border-dark-700/50 flex flex-col z-40">
      {/* Logo + workspace */}
      <div className="p-6 border-b border-dark-700/50">
        <h1 className="text-xl font-bold gradient-text tracking-tight">DataSphere AI</h1>
        <p className="text-xs text-dark-400 mt-1">Natural Language Analytics</p>
        {workspaceName && (
          <div className="mt-4 rounded-xl bg-dark-800/60 border border-dark-700/50 px-3 py-2">
            <p className="text-[10px] uppercase tracking-wider text-dark-500">Workspace</p>
            <p className="text-sm text-dark-200 font-medium truncate" title={workspaceName}
               data-testid="workspace-name">{workspaceName}</p>
          </div>
        )}
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-4 space-y-1 overflow-y-auto" aria-label="Main">
        {visible.map(item => (
          <NavLink key={item.to} to={item.to}
            className={({ isActive }) =>
              `flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium
               transition-all duration-200
               ${isActive
                 ? 'bg-primary-600/15 text-primary-400 border border-primary-500/20'
                 : 'text-dark-400 hover:text-dark-200 hover:bg-dark-800 border border-transparent'}`
            }>
            <span className="text-lg" aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      {/* User footer */}
      <div className="p-4 border-t border-dark-700/50 space-y-2">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-primary-600/20 flex items-center
                          justify-center text-primary-400 text-sm font-bold flex-shrink-0">
            {user?.name?.charAt(0)?.toUpperCase() || 'U'}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-dark-200 truncate">{user?.name}</p>
            <p className="text-xs text-dark-500 truncate">{user?.email}</p>
          </div>
        </div>

        <span className={`inline-flex text-xs px-2.5 py-0.5 rounded-full border ${badge.cls}`}
              data-testid="role-badge">
          {badge.label}
        </span>

        <button onClick={handleLogout}
          className="w-full text-left px-4 py-2 text-sm text-dark-400
                     hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-all">
          ← Sign Out
        </button>
      </div>
    </aside>
  );
}
