import { useState, useEffect } from 'react';
import { useAuth }              from '../context/AuthContext';
import { getUsers, createUser, updateUserRole, updateUserStatus, deleteUser } from '../services/userService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';

// ── Constants ─────────────────────────────────────────────────────────────────
const ROLE_OPTIONS = [
  { value: 'ROLE_ADMIN',  label: 'Administrator', desc: 'Full workspace access'        },
  { value: 'ROLE_EDITOR', label: 'Editor',        desc: 'AI queries & Saved Insights'  },
  { value: 'ROLE_VIEWER', label: 'Viewer',        desc: 'Schemas & Saved Insights'     },
];

const ROLE_STYLE = {
  ROLE_ADMIN:  'text-amber-400   bg-amber-500/10   border-amber-500/20',
  ROLE_EDITOR: 'text-primary-400 bg-primary-500/10 border-primary-500/20',
  ROLE_VIEWER: 'text-dark-300   bg-dark-700/50    border-dark-600',
};

const ROLE_LABEL = {
  ROLE_ADMIN:  'Administrator',
  ROLE_EDITOR: 'Editor',
  ROLE_VIEWER: 'Viewer',
};

// ── Create User Form ──────────────────────────────────────────────────────────
function CreateUserForm({ onCreated }) {
  const [form,  setForm]   = useState({ name: '', email: '', password: '', role: 'ROLE_VIEWER' });
  const [error, setError]  = useState('');
  const [busy,  setBusy]   = useState(false);

  const handleChange = e => setForm(f => ({ ...f, [e.target.name]: e.target.value }));

  const handleSubmit = async e => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const { data } = await createUser(form);
      onCreated(data.user);
      setForm({ name: '', email: '', password: '', role: 'ROLE_VIEWER' });
    } catch (err) {
      setError(errorMessage(err, 'Failed to create user.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card animate-slide-up">
      <h2 className="text-lg font-semibold text-dark-100 mb-4">Create New User</h2>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm
                        rounded-xl px-4 py-3 mb-4">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-dark-300 mb-1.5">Full Name</label>
          <input type="text" name="name" value={form.name} onChange={handleChange} required
            className="w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                       text-dark-100 placeholder-dark-500 focus:border-primary-500 transition-all"
            placeholder="Jane Smith" />
        </div>

        <div>
          <label className="block text-sm font-medium text-dark-300 mb-1.5">Email</label>
          <input type="email" name="email" value={form.email} onChange={handleChange} required
            className="w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                       text-dark-100 placeholder-dark-500 focus:border-primary-500 transition-all"
            placeholder="jane@example.com" />
        </div>

        <div>
          <label className="block text-sm font-medium text-dark-300 mb-1.5">Password</label>
          <input type="password" name="password" value={form.password} onChange={handleChange}
            required minLength={8}
            className="w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                       text-dark-100 placeholder-dark-500 focus:border-primary-500 transition-all"
            placeholder="Min 8 characters" />
        </div>

        {/* Role dropdown — admin selects role, not the user */}
        <div>
          <label className="block text-sm font-medium text-dark-300 mb-1.5">
            Assign Role
          </label>
          <select name="role" value={form.role} onChange={handleChange}
            className="w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                       text-dark-100 focus:border-primary-500 transition-all cursor-pointer">
            {ROLE_OPTIONS.map(r => (
              <option key={r.value} value={r.value}>{r.label} — {r.desc}</option>
            ))}
          </select>
        </div>

        <div className="col-span-2 flex justify-end gap-3 mt-1">
          <button type="submit" disabled={busy} className="btn-primary disabled:opacity-50">
            {busy ? 'Creating...' : 'Create User & Assign Role →'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function UsersPage() {
  const { user: me, workspaceName }   = useAuth();
  const [users,      setUsers]        = useState([]);
  const [loading,    setLoading]      = useState(true);
  const [error,      setError]        = useState('');
  const [showForm,   setShowForm]     = useState(false);
  const [saving,     setSaving]       = useState({});
  const [deleteConf, setDeleteConf]   = useState(null);  // userId pending delete confirm
  const [actionError, setActionError] = useState('');    // e.g. 'cannot remove the last admin'

  useEffect(() => { loadUsers(); }, []);

  const loadUsers = async () => {
    setLoading(true); setError('');
    try {
      const { data } = await getUsers();
      setUsers(data.users);
    } catch (err) {
      setError(errorMessage(err, 'Failed to load users.'));
    } finally {
      setLoading(false);
    }
  };

  const handleCreated = (newUser) => {
    setUsers(prev => [...prev, newUser]);
    setShowForm(false);
  };

  const handleRoleChange = async (userId, newRole) => {
    setActionError('');
    setSaving(s => ({ ...s, [userId]: true }));
    try {
      await updateUserRole(userId, newRole);
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, role: newRole } : u));
    } catch (err) {
      setActionError(errorMessage(err, 'Failed to update role.'));
    } finally {
      setSaving(s => ({ ...s, [userId]: false }));
    }
  };

  const handleStatusToggle = async (userId, current) => {
    const next = current === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    setActionError('');
    setSaving(s => ({ ...s, [userId + '_s']: true }));
    try {
      await updateUserStatus(userId, next);
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, status: next } : u));
    } catch (err) {
      setActionError(errorMessage(err, 'Failed to update status.'));
    } finally {
      setSaving(s => ({ ...s, [userId + '_s']: false }));
    }
  };

  const handleDelete = async (userId) => {
    setActionError('');
    try {
      await deleteUser(userId);
      setUsers(prev => prev.filter(u => u.id !== userId));
    } catch (err) {
      setActionError(errorMessage(err, 'Failed to delete user.'));
    } finally {
      setDeleteConf(null);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-96">
      <LoadingSpinner size="lg" text="Loading users..." />
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">User Management</h1>
          <p className="text-dark-400 text-sm mt-1">
            {users.length} member{users.length !== 1 ? 's' : ''}{workspaceName ? ` in ${workspaceName}` : ''} · RBAC enforced
          </p>
        </div>
        <button onClick={() => setShowForm(v => !v)} className="btn-primary">
          {showForm ? '✕ Cancel' : '+ Create User'}
        </button>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">
          {error}
        </div>
      )}

      {actionError && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3
                        flex items-start justify-between gap-3" role="alert" data-testid="action-error">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError('')} aria-label="Dismiss"
            className="text-red-400/70 hover:text-red-300 leading-none">×</button>
        </div>
      )}

      {/* Enterprise RBAC Flow explanation */}
      <div className="grid grid-cols-3 gap-3">
        {ROLE_OPTIONS.map(r => (
          <div key={r.value} className="card !p-4 space-y-1.5">
            <span className={`inline-flex text-xs px-2.5 py-0.5 rounded-full border ${ROLE_STYLE[r.value]}`}>
              {r.label}
            </span>
            <p className="text-xs text-dark-400">{r.desc}</p>
            <p className="text-xs text-dark-600">
              {r.value === 'ROLE_ADMIN'  && 'Users, connections, audit log, AI queries'}
              {r.value === 'ROLE_EDITOR' && 'Ask AI, refresh schemas, pin charts'}
              {r.value === 'ROLE_VIEWER' && 'Browse schemas, open Saved Insights'}
            </p>
          </div>
        ))}
      </div>

      {/* Create user form */}
      {showForm && <CreateUserForm onCreated={handleCreated} />}

      {/* Users table */}
      <div className="card !p-0 overflow-hidden">
        <div className="px-6 py-4 border-b border-dark-700/50 flex items-center justify-between">
          <h2 className="font-semibold text-dark-100">Workspace Members</h2>
          <span className="text-xs text-dark-500">Role changes take effect immediately</span>
        </div>

        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-dark-700/40">
              {['User', 'Role', 'Status', 'Joined', 'Actions'].map(h => (
                <th key={h} className="text-left px-6 py-3 text-xs font-semibold
                                       text-dark-400 uppercase tracking-wider">{h}</th>
              ))}
            </tr>
          </thead>

          <tbody className="divide-y divide-dark-700/20">
            {users.map(u => {
              const isMe    = u.id === me?.id;
              const isBusy  = !!saving[u.id];
              const isBusyS = !!saving[u.id + '_s'];

              return (
                <tr key={u.id} className={`hover:bg-dark-800/20 transition-colors ${isMe ? 'bg-primary-600/5' : ''}`}>

                  {/* Name + email */}
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-primary-600/20 flex items-center
                                      justify-center text-primary-400 text-xs font-bold flex-shrink-0">
                        {u.name?.charAt(0)?.toUpperCase() || '?'}
                      </div>
                      <div>
                        <p className="font-medium text-dark-100">
                          {u.name}
                          {isMe && <span className="ml-2 text-xs text-primary-400">(you)</span>}
                        </p>
                        <p className="text-xs text-dark-500">{u.email}</p>
                      </div>
                    </div>
                  </td>

                  {/* Role — dropdown for others, badge for self */}
                  <td className="px-6 py-4">
                    {isMe ? (
                      <span className={`inline-flex text-xs px-2.5 py-1 rounded-full border ${ROLE_STYLE[u.role]}`}>
                        {ROLE_LABEL[u.role]}
                      </span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <select value={u.role} disabled={isBusy}
                          onChange={e => handleRoleChange(u.id, e.target.value)}
                          className="bg-dark-800 border border-dark-600 rounded-lg px-3 py-1.5
                                     text-xs text-dark-200 focus:border-primary-500 transition-all
                                     disabled:opacity-50 cursor-pointer">
                          {ROLE_OPTIONS.map(r => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                          ))}
                        </select>
                        {isBusy && <span className="text-xs text-dark-500 animate-pulse">saving…</span>}
                      </div>
                    )}
                  </td>

                  {/* Status */}
                  <td className="px-6 py-4">
                    <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1
                                      rounded-full border
                                      ${u.status === 'ACTIVE'
                                        ? 'text-green-400 bg-green-500/10 border-green-500/20'
                                        : 'text-red-400  bg-red-500/10  border-red-500/20'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full
                                        ${u.status === 'ACTIVE' ? 'bg-green-400' : 'bg-red-400'}`} />
                      {u.status}
                    </span>
                  </td>

                  {/* Joined */}
                  <td className="px-6 py-4 text-xs text-dark-500">
                    {new Date(u.created_at).toLocaleDateString()}
                  </td>

                  {/* Actions */}
                  <td className="px-6 py-4">
                    {isMe ? (
                      <span className="text-xs text-dark-600">—</span>
                    ) : (
                      <div className="flex items-center gap-2">
                        {/* Suspend / Activate */}
                        <button disabled={isBusyS}
                          onClick={() => handleStatusToggle(u.id, u.status)}
                          className={`text-xs px-2.5 py-1 rounded-lg border transition-all disabled:opacity-50
                            ${u.status === 'ACTIVE'
                              ? 'text-amber-400 border-amber-500/20 hover:bg-amber-500/10'
                              : 'text-green-400 border-green-500/20 hover:bg-green-500/10'}`}>
                          {isBusyS ? '…' : u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                        </button>

                        {/* Delete with confirm */}
                        {deleteConf === u.id ? (
                          <>
                            <button onClick={() => handleDelete(u.id)}
                              className="text-xs px-2.5 py-1 rounded-lg border
                                         text-red-400 border-red-500/20 hover:bg-red-500/10 transition-all">
                              Confirm
                            </button>
                            <button onClick={() => setDeleteConf(null)}
                              className="text-xs px-2.5 py-1 rounded-lg border
                                         text-dark-400 border-dark-600 hover:bg-dark-700 transition-all">
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button onClick={() => setDeleteConf(u.id)}
                            className="text-xs px-2.5 py-1 rounded-lg border
                                       text-dark-500 border-dark-700 hover:text-red-400
                                       hover:border-red-500/20 transition-all">
                            Delete
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {users.length === 0 && (
          <div className="text-center py-12 text-dark-400 text-sm">No users yet.</div>
        )}
      </div>
    </div>
  );
}
