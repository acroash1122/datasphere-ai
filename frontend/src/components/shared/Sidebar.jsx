import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth, ROLES }       from '../../context/AuthContext';

const ROLE_BADGE = {
  [ROLES.ADMIN]:  { label: 'Administrator', cls: 'text-amber-400   bg-amber-500/10   border-amber-500/20'   },
  [ROLES.EDITOR]: { label: 'Editor',        cls: 'text-primary-400 bg-primary-500/10 border-primary-500/20' },
  [ROLES.VIEWER]: { label: 'Viewer',        cls: 'text-dark-300   bg-dark-700/50    border-dark-600'       },
};

// Nav items keyed by minimum role required to see them
const NAV = [
  { to: '/connections', label: 'Connections',     icon: '🔗', minRole: ROLES.ADMIN  },
  { to: '/users',       label: 'User Management', icon: '👥', minRole: ROLES.ADMIN  },
  { to: '/chat',        label: 'AI Chat',          icon: '💬', minRole: ROLES.EDITOR },
  { to: '/dashboard',   label: 'Dashboard',        icon: '📊', minRole: ROLES.VIEWER },
];

export default function Sidebar() {
  const { user, logout, hasMinRole } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => { logout(); navigate('/login'); };

  const visible = NAV.filter(item => hasMinRole(item.minRole));
  const badge   = ROLE_BADGE[user?.role] || ROLE_BADGE[ROLES.VIEWER];

  return (
    <aside className="fixed left-0 top-0 h-screen w-64 bg-dark-900/95 backdrop-blur-xl
                      border-r border-dark-700/50 flex flex-col z-50">
      {/* Logo */}
      <div className="p-6 border-b border-dark-700/50">
        <h1 className="text-xl font-bold gradient-text tracking-tight">DataSphere AI</h1>
        <p className="text-xs text-dark-400 mt-1">Natural Language Analytics</p>
      </div>

      {/* Navigation */}
      <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
        {visible.map(item => (
          <NavLink key={item.to} to={item.to}
            className={({ isActive }) =>
              `flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-medium
               transition-all duration-200
               ${isActive
                 ? 'bg-primary-600/15 text-primary-400 border border-primary-500/20'
                 : 'text-dark-400 hover:text-dark-200 hover:bg-dark-800'}`
            }>
            <span className="text-lg">{item.icon}</span>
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

        <span className={`inline-flex text-xs px-2.5 py-0.5 rounded-full border ${badge.cls}`}>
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
