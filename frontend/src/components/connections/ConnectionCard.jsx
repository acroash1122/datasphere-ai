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

  return (
    <div className="card flex flex-col gap-4" data-testid="connection-card">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold text-dark-100 truncate">{conn.connection_name}</h3>
          <p className="text-sm text-dark-400 mt-1 font-mono truncate">
            {conn.db_username ? `${conn.db_username}@` : ''}{conn.host}:{conn.port} / {conn.database_name}
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border
                          text-xs font-medium flex-shrink-0 ${status.cls}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${status.dot}`} />
          {conn.status || 'UNKNOWN'}
        </span>
      </div>

      {/* Meta */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-dark-500">
        <span title={formatDateTime(conn.last_synced_at)}>
          Last synced <span className="text-dark-300">{timeAgo(conn.last_synced_at)}</span>
        </span>
        <span className={conn.ssl ? 'text-green-400/80' : ''}>{conn.ssl ? 'SSL on' : 'SSL off'}</span>
        <span>Added {formatDateTime(conn.created_at)}</span>
      </div>

      {conn.privilege_warning && <PrivilegeWarning detail={conn.privilege_warning} />}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 mt-auto pt-1">
        <Link to={`/schema/${conn.id}`}
              className={`${linkBtn} text-dark-200 border-dark-600 hover:bg-dark-700`}>
          View schema
        </Link>
        {canRefresh && (
          <button type="button" onClick={() => onRefresh?.(conn)} disabled={refreshing}
                  className={`${linkBtn} text-dark-200 border-dark-600 hover:bg-dark-700 disabled:opacity-50`}>
            {refreshing ? 'Refreshing...' : 'Refresh schema'}
          </button>
        )}
        {canAsk && (
          <Link to={`/chat?connection=${conn.id}`}
                className={`${linkBtn} text-primary-300 border-primary-500/30 hover:bg-primary-500/10`}>
            Ask AI
          </Link>
        )}
        {canManage && (
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={() => onEdit?.(conn)}
                    className={`${linkBtn} text-dark-300 border-dark-600 hover:bg-dark-700`}>
              Edit
            </button>
            <button type="button" onClick={() => onDelete?.(conn)}
                    className={`${linkBtn} text-dark-500 border-dark-700 hover:text-red-400 hover:border-red-500/20`}>
              Delete
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
