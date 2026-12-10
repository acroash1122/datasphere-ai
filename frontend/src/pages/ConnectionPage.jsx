import Icon from '../components/shared/Icon';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth, PERMISSIONS } from '../context/AuthContext';
import {
  getConnections, createConnection, updateConnection, deleteConnection, refreshSchema,
} from '../services/connectionService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import Modal from '../components/shared/Modal';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import Toast, { useToast } from '../components/shared/Toast';
import ConnectionForm from '../components/connections/ConnectionForm';
import ConnectionCard from '../components/connections/ConnectionCard';
import PrivilegeWarning from '../components/connections/PrivilegeWarning';
import Notice from '../components/shared/Notice';
import DismissibleAlert from '../components/shared/DismissibleAlert';

// ═══════════════════════════════════════════════════════════
// Connections — every role lists; Admins create / edit / delete
// ═══════════════════════════════════════════════════════════

export default function ConnectionPage() {
  const { can } = useAuth();
  const canManage  = can(PERMISSIONS.CONNECTIONS_MANAGE);
  const canRefresh = can(PERMISSIONS.SCHEMA_REFRESH);
  const canAsk     = can(PERMISSIONS.QUERY_ASK);

  const [connections, setConnections] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading]   = useState(true);
  const [loadError, setLoadError] = useState('');

  // Create
  const [showForm, setShowForm]   = useState(false);
  const [creating, setCreating]   = useState(false);
  const [createError, setCreateError] = useState('');
  const [created, setCreated]     = useState(null);   // { name, tables, privilege_warning }
  const noticeId = useRef(0);
  const [formKey, setFormKey]     = useState(0);      // remount = reset the form

  // Edit / delete / refresh
  const [editing, setEditing]     = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [deleting, setDeleting]   = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [refreshingId, setRefreshingId] = useState(null);

  const [toast, showToast, closeToast] = useToast();

  const loadConnections = useCallback(async () => {
    setLoadError('');
    try {
      const { data } = await getConnections();
      setConnections(data.connections || []);
    } catch (err) {
      setLoadError(errorMessage(err, 'Failed to load connections.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadConnections(); }, [loadConnections]);

  // ── Create ──────────────────────────────────────────────
  const handleCreate = async (body) => {
    setCreateError(''); setCreated(null);
    setCreating(true);
    try {
      const { data } = await createConnection(body);
      setCreated({
        id: ++noticeId.current,
        successVisible: true,
        warningVisible: body.db_type === 'mongodb' || Boolean(data.privilege_warning ?? data.connection?.privilege_warning),
        name: data.connection?.connection_name || body.connection_name,
        tables: data.schema_table_count,
        itemLabel: body.db_type === 'mongodb' ? 'collection' : 'table',
        privilege_warning: data.privilege_warning ?? data.connection?.privilege_warning ?? null,
      });
      setShowForm(false);
      setFormKey(k => k + 1);
      loadConnections();
    } catch (err) {
      setCreateError(errorMessage(err, 'Connection failed.'));
    } finally {
      setCreating(false);
    }
  };

  const dismissCreatedNotice = (part) => setCreated(current => {
    if (!current) return null;
    const next = { ...current, [part]: false };
    return next.successVisible || next.warningVisible ? next : null;
  });

  // ── Edit (re-tested by the server before saving) ────────
  const handleEdit = async (body) => {
    setEditError('');
    setEditSaving(true);
    try {
      const { data } = await updateConnection(editing.id, body);
      setEditing(null);
      showToast(data?.privilege_warning
        ? 'Connection saved — this user can still modify data'
        : 'Connection re-tested and saved', data?.privilege_warning ? 'warning' : 'success');
      loadConnections();
    } catch (err) {
      setEditError(errorMessage(err, 'Could not save the connection.'));
    } finally {
      setEditSaving(false);
    }
  };

  // ── Delete (soft delete on the server) ──────────────────
  const handleDelete = async () => {
    setDeleteError('');
    setDeleteBusy(true);
    try {
      await deleteConnection(deleting.id);
      setConnections(prev => prev.filter(c => c.id !== deleting.id));
      showToast(`Deleted "${deleting.connection_name}"`);
      setDeleting(null);
    } catch (err) {
      setDeleteError(errorMessage(err, 'Could not delete the connection.'));
    } finally {
      setDeleteBusy(false);
    }
  };

  // ── Refresh schema ──────────────────────────────────────
  const handleRefresh = async (conn) => {
    setRefreshingId(conn.id);
    try {
      const { data } = await refreshSchema(conn.id);
      setConnections(prev => prev.map(c => c.id === conn.id
        ? { ...c, last_synced_at: data.last_synced_at ?? c.last_synced_at, status: 'CONNECTED' }
        : c));
      if (data.changed) {
        const n = data.schema_table_count;
        showToast(`Schema updated${typeof n === 'number' ? ` — ${n} table${n === 1 ? '' : 's'}` : ''}`);
      } else {
        showToast(data.message || 'No changes', 'info');
      }
    } catch (err) {
      showToast(errorMessage(err, 'Schema refresh failed.'), 'error');
    } finally {
      setRefreshingId(null);
    }
  };

  const query = search.trim().toLowerCase();
  const visible = connections.filter(conn =>
    [conn.connection_name, conn.database_name, conn.host, conn.db_type].some(value =>
      value?.toLowerCase().includes(query)));

  if (loading) return (
    <div className="flex items-center justify-center h-96">
      <LoadingSpinner size="lg" text="Loading connections..." />
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">Database Connections</h1>
          <p className="text-dark-400 text-sm mt-1">
            {canManage
              ? 'Connect PostgreSQL and MongoDB databases for your workspace'
              : 'Databases shared with your workspace'}
          </p>
        </div>
        {canManage && (
          <button onClick={() => { setShowForm(v => !v); setCreateError(''); }}
                  className="btn-primary flex items-center gap-2">
            {showForm ? 'Cancel' : <><Icon name="plus" size={18} /> New Connection</>}
          </button>
        )}
      </div>

      {/* Messages */}
      {loadError && (
        <DismissibleAlert resetKey={loadError} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">
          <p>{loadError}</p>
          <button type="button" className="btn-secondary mt-3" onClick={() => { setLoading(true); loadConnections(); }}>Try again</button>
        </DismissibleAlert>
      )}
      {created && (
        <div key={created.id} className="space-y-2 animate-slide-up" data-testid="create-success">
          {created.successVisible && <Notice onClose={() => dismissCreatedNotice('successVisible')}
            className="bg-green-500/10 border border-green-500/30 text-green-400 text-sm rounded-xl px-4 py-3">
            ✓ Connected “{created.name}”.
            {typeof created.tables === 'number' && ` ${created.tables} ${created.itemLabel}${created.tables === 1 ? '' : 's'} extracted.`}
          </Notice>}
          {created.warningVisible && (created.itemLabel === 'collection' ? (
            <Notice duration={10000} onClose={() => dismissCreatedNotice('warningVisible')}
              className="bg-amber-500/10 border border-amber-500/30 text-amber-300 text-sm rounded-xl px-4 py-3">
              Use a read-only MongoDB account. Collection discovery does not verify write permissions.
            </Notice>
          ) : <PrivilegeWarning detail={created.privilege_warning} onClose={() => dismissCreatedNotice('warningVisible')} />)}
        </div>
      )}

      {/* Create form (Admin) */}
      {canManage && showForm && (
        <div className="card animate-slide-up">
          <h2 className="text-lg font-semibold text-dark-100 mb-4">Add Database Connection</h2>
          {createError && (
            <DismissibleAlert resetKey={createError} onClose={() => setCreateError('')} id="create-connection-error" className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3 mb-4">
              {createError}
            </DismissibleAlert>
          )}
          <ConnectionForm key={formKey} saving={creating} onSubmit={handleCreate} descriptionId={createError ? 'create-connection-error' : undefined}
                          onCancel={() => setShowForm(false)} />
        </div>
      )}

      {!showForm && connections.length > 0 && (
        <div className="dashboard-toolbar">
          <p className="text-sm text-muted">{visible.length} of {connections.length} data sources</p>
          <input type="search" aria-label="Search connections" placeholder="Search connections…"
            className="input-field sm:max-w-xs" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
      )}

      {/* Connection cards */}
      {!loadError && connections.length === 0 ? (
        <div className="card text-center py-16">
          <div className="empty-icon mx-auto"><Icon name="database" size={26} /></div>
          <h3 className="text-lg font-semibold text-dark-200 mb-2">No connections yet</h3>
          <p className="text-dark-400 text-sm">
            {canManage
              ? 'Add a PostgreSQL or MongoDB connection to ask questions about your data.'
              : 'Your workspace Administrator has not connected a database yet.'}
          </p>
        </div>
      ) : (
        <div className="connection-list">
          {visible.length === 0 && connections.length > 0 && <p className="empty-state col-span-full">No connections match your search.</p>}
          {visible.map(conn => (
            <ConnectionCard key={conn.id} conn={conn}
              canManage={canManage} canRefresh={canRefresh} canAsk={canAsk}
              refreshing={refreshingId === conn.id}
              onRefresh={handleRefresh}
              onEdit={c => { setEditError(''); setEditing(c); }}
              onDelete={c => { setDeleteError(''); setDeleting(c); }} />
          ))}
        </div>
      )}

      {/* Edit modal */}
      {editing && (
        <Modal title={`Edit “${editing.connection_name}”`} onClose={() => setEditing(null)} busy={editSaving}
               width="max-w-2xl">
          {editError && (
            <DismissibleAlert resetKey={editError} onClose={() => setEditError('')} id="edit-connection-error" className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3 mb-4">
              {editError}
            </DismissibleAlert>
          )}
          <ConnectionForm initial={editing} saving={editSaving} onSubmit={handleEdit} descriptionId={editError ? 'edit-connection-error' : undefined}
                          onCancel={() => setEditing(null)} />
        </Modal>
      )}

      {/* Delete confirmation */}
      {deleting && (
        <ConfirmDialog title="Delete connection?"
          message={`“${deleting.connection_name}” will be removed for everyone in the workspace. Saved insights that use it will stop refreshing. Audit history is kept.`}
          confirmLabel="Delete connection" busy={deleteBusy} error={deleteError}
          onConfirm={handleDelete} onCancel={() => setDeleting(null)} />
      )}

      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
