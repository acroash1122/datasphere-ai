import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../shared/Icon';
import PrivilegeWarning from './PrivilegeWarning';
import { formatDateTime, timeAgo } from '../shared/format';

const STATUS_STYLE = {
  CONNECTED: 'bg-green-500/10 text-green-400',
  ERROR: 'bg-red-500/10 text-red-400',
};
const action = 'connection-action';

export default function ConnectionCard({
  conn, canManage = false, canRefresh = false, canAsk = false,
  refreshing = false, onRefresh, onEdit, onDelete,
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const statusStyle = STATUS_STYLE[conn.status] || 'bg-dark-800 text-dark-300';
  const isMongo = conn.db_type === 'mongodb';

  return (
    <article className="connection-list-card" data-testid="connection-card">
      <header className="connection-heading">
        <span className="brand-mark !w-9 !h-9"><Icon name="database" size={19} /></span>
        <div className="min-w-0">
          <h3 className="font-semibold text-dark-100 break-words">{conn.connection_name}</h3>
          <p className="text-xs text-muted">{isMongo ? 'MongoDB' : 'PostgreSQL'}</p>
        </div>
        <span className={`connection-status ${statusStyle}`}>
          <span aria-hidden="true" />{conn.status || 'UNKNOWN'}
        </span>
      </header>

      <div className="connection-actions">
        <Link to={`/schema/${conn.id}`} className={action}>View schema</Link>
        {canAsk && <Link to={`/chat?connection=${conn.id}`} className={`${action} text-primary-300`}>Ask AI</Link>}
        <button type="button" className={`${action} ml-auto`} aria-expanded={expanded}
          aria-controls={detailsId} aria-label={`Details for ${conn.connection_name}`}
          onClick={() => setExpanded(value => !value)}>
          Details <Icon name="chevronDown" size={15} className={expanded ? 'rotate-180' : ''} />
        </button>
      </div>

      <div id={detailsId} className="connection-details" hidden={!expanded}>
        <dl className="connection-meta">
          <div><dt>Host and port</dt><dd>{conn.host}:{conn.port}</dd></div>
          <div><dt>Database</dt><dd>{conn.database_name}</dd></div>
          <div><dt>Username</dt><dd>{conn.db_username || '—'}</dd></div>
          <div><dt>Encryption</dt><dd>{conn.ssl ? 'SSL on' : 'SSL off'}</dd></div>
          <div><dt>Schema synced</dt><dd title={formatDateTime(conn.last_synced_at)}>{timeAgo(conn.last_synced_at)}</dd></div>
          <div><dt>Added</dt><dd>{formatDateTime(conn.created_at)}</dd></div>
        </dl>
        {isMongo ? (
          <p className="connection-note">Account permissions unverified. Use a read-only account.</p>
        ) : conn.privilege_warning && <PrivilegeWarning detail={conn.privilege_warning} />}
        {((canRefresh && !isMongo) || canManage) && (
          <div className="connection-maintenance">
            {canRefresh && !isMongo && <button type="button" className={action}
              onClick={() => onRefresh?.(conn)} disabled={refreshing}>
              {refreshing ? 'Refreshing...' : 'Refresh schema'}
            </button>}
            {canManage && !isMongo && <button type="button" className={action} onClick={() => onEdit?.(conn)}>Edit</button>}
            {canManage && <button type="button" className={`${action} text-red-400 ml-auto`}
              onClick={() => onDelete?.(conn)}>Delete</button>}
          </div>
        )}
      </div>
    </article>
  );
}
