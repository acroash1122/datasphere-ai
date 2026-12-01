import Icon from '../shared/Icon';
import { Link } from 'react-router-dom';
import PrivilegeWarning from './PrivilegeWarning';
import { formatDateTime, timeAgo } from '../shared/format';

// ═══════════════════════════════════════════════════════════
// ConnectionCard — one workspace connection
// ═══════════════════════════════════════════════════════════
// Everyone: status, host/db, last synced, "View schema".
// schema:refresh → "Refresh schema"; query:ask → "Ask AI";
// connections:manage → Edit / Delete.

const STATUS_STYLE = {
  CONNECTED: { dot: 'bg-green-400', cls: 'bg-green-500/10 text-green-400 border-green-500/20' },
  ERROR:     { dot: 'bg-red-400',   cls: 'bg-red-500/10 text-red-400 border-red-500/20'       },
};
const STATUS_FALLBACK = { dot: 'bg-dark-400', cls: 'bg-dark-700/50 text-dark-300 border-dark-600' };

const linkBtn = `text-xs px-3 py-1.5 rounded-lg border transition-all`;

export default function ConnectionCard({
  conn, canManage = false, canRefresh = false, canAsk = false,
  refreshing = false, onRefresh, onEdit, onDelete,
}) {
  const status = STATUS_STYLE[conn.status] || STATUS_FALLBACK;
  const isMongo = conn.db_type === 'mongodb';

  return (
    <div className="connection-list-card" data-testid="connection-card">
      <div className="connection-heading">
        <span className="brand-mark !w-9 !h-9"><Icon name="database" size={20} /></span>
        <div className="min-w-0">
          <h3 className="font-medium text-sm text-dark-100 truncate" title={conn.connection_name}>{conn.connection_name}</h3>
          <p className="text-xs text-muted mt-1 font-mono truncate" title={`${conn.host}:${conn.port} / ${conn.database_name}`}>
            {conn.db_username ? `${conn.db_username}@` : ''}{conn.host}:{conn.port} / {conn.database_name}
          </p>
        </div>
        <span className={`connection-status inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[10px] font-medium shrink-0 ${status.cls}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${status.dot}`} aria-hidden="true" />{conn.status || 'UNKNOWN'}
        </span>
      </div>
      <div className="connection-meta">
        <span title={formatDateTime(conn.last_synced_at)}>Schema synced <span className="text-dark-200">{timeAgo(conn.last_synced_at)}</span></span>
        <span className="inline-flex items-center gap-1.5"><Icon name="shield" size={13} />{conn.ssl ? 'SSL on' : 'SSL off'}</span>
        <span>Added {formatDateTime(conn.created_at)}</span>
      </div>
      {isMongo ? (
        <p className="px-4 sm:px-5 pb-4 text-xs text-muted">
          MongoDB · Account permissions unverified. Use a read-only account.
        </p>
      ) : conn.privilege_warning && (
        <div className="px-4 sm:px-5 pb-4">
          <PrivilegeWarning detail={conn.privilege_warning} />
        </div>
      )}
      <div className="connection-actions">
        <Link to={`/schema/${conn.id}`} className={`${linkBtn} text-dark-200 border-dark-600 hover:bg-dark-700`}>View schema</Link>
        {canRefresh && !isMongo && <button type="button" onClick={() => onRefresh?.(conn)} disabled={refreshing}
          className={`${linkBtn} text-dark-200 border-dark-600 hover:bg-dark-700 disabled:opacity-50`}>
          {refreshing ? 'Refreshing...' : 'Refresh schema'}
        </button>}
        {canAsk && <Link to={`/chat?connection=${conn.id}`} className={`${linkBtn} text-primary-200 border-primary-500/40 hover:bg-primary-500/10`}>Ask AI</Link>}
        {canManage && <div className="connection-admin ml-auto flex gap-2">
          {!isMongo && <button type="button" onClick={() => onEdit?.(conn)} className={`${linkBtn} text-dark-300 border-dark-600 hover:bg-dark-700`}>Edit</button>}
          <button type="button" onClick={() => onDelete?.(conn)} className={`${linkBtn} text-muted border-dark-700 hover:text-red-400 hover:border-red-500/20`}>Delete</button>
        </div>}
      </div>
    </div>
  );
}
