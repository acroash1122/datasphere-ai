import Icon from '../components/shared/Icon';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { useAuth, PERMISSIONS } from '../context/AuthContext';
import { getSchema, getConnections, refreshSchema } from '../services/connectionService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import Toast, { useToast } from '../components/shared/Toast';
import { formatDateTime, timeAgo } from '../components/shared/format';

// ═══════════════════════════════════════════════════════════
// Schema viewer — every role (Viewers included)
// ═══════════════════════════════════════════════════════════
// Tables with PK/FK badges, references, approximate row counts
// (pg reltuples, when the extractor has them), last synced and
// a refresh button for schema:refresh.

const formatCount = n => Number(n).toLocaleString('en-US');

export default function SchemaPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const canRefresh = can(PERMISSIONS.SCHEMA_REFRESH);
  const canAsk     = can(PERMISSIONS.QUERY_ASK);

  const [schema, setSchema]         = useState(null);
  const [lastSynced, setLastSynced] = useState(null);
  const [connection, setConnection] = useState(null);
  const [loading, setLoading]       = useState(true);
  const [error, setError]           = useState('');
  const [expanded, setExpanded]     = useState({});
  const [filter, setFilter]         = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [toast, showToast, closeToast] = useToast();

  const loadSchema = useCallback(async () => {
    const { data } = await getSchema(id);
    setSchema(data.schema);
    setLastSynced(data.last_synced_at || null);
  }, [id]);

  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    Promise.allSettled([loadSchema(), getConnections()])
      .then(([schemaRes, connRes]) => {
        if (!active) return;
        if (schemaRes.status === 'rejected') {
          setError(errorMessage(schemaRes.reason, 'Failed to load schema. Please try again.'));
        }
        if (connRes.status === 'fulfilled') {
          setConnection((connRes.value.data.connections || []).find(c => c.id === id) || null);
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, loadSchema]);

  const tables = useMemo(() => {
    const all = schema?.tables || [];
    const q = filter.trim().toLowerCase();
    if (!q) return all;
    return all.filter(t => t.name.toLowerCase().includes(q)
      || (t.columns || []).some(c => c.name.toLowerCase().includes(q)));
  }, [schema, filter]);

  const toggle = (name) => setExpanded(p => ({ ...p, [name]: !p[name] }));
  const allOpen = tables.length > 0 && tables.every(t => expanded[t.name]);
  const toggleAll = () => setExpanded(allOpen ? {} : Object.fromEntries(tables.map(t => [t.name, true])));

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const { data } = await refreshSchema(id);
      if (data.changed) {
        await loadSchema();
        showToast('Schema updated');
      } else {
        setLastSynced(data.last_synced_at || lastSynced);
        showToast(data.message || 'No changes', 'info');
      }
    } catch (err) {
      showToast(errorMessage(err, 'Schema refresh failed.'), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  if (loading) return <div className="flex justify-center h-96"><LoadingSpinner size="lg" text="Loading schema..." /></div>;
  if (error) return (
    <div className="card text-center py-16">
      <p className="text-red-400 mb-4">{error}</p>
      <button onClick={() => navigate('/connections')} className="btn-secondary">← Back to Connections</button>
    </div>
  );
  if (!schema) return <div className="card text-center py-16"><p className="text-dark-400">Schema not found.</p></div>;

  if (Array.isArray(schema.collections)) {
    const count = schema.collections.length;

    return (
      <div className="space-y-6 animate-fade-in">
        <div className="page-header">
          <div>
            <h1 className="text-2xl font-bold text-dark-100">
              {connection?.connection_name ?? 'MongoDB Schema'}
            </h1>
            <p className="text-dark-400 text-sm mt-1">
              {count} {count === 1 ? 'collection' : 'collections'} · last synced {timeAgo(lastSynced)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/connections" className="btn-secondary">← Back</Link>
            {canAsk && <Link to={`/chat?connection=${id}`} className="btn-primary">Query with AI</Link>}
            {canRefresh && (
              <button type="button" onClick={handleRefresh} disabled={refreshing} className="btn-secondary disabled:opacity-50">
                {refreshing ? 'Refreshing...' : 'Refresh schema'}
              </button>
            )}
          </div>
        </div>
        <Toast toast={toast} onClose={closeToast} />
        {count === 0 ? (
          <p className="card text-dark-400">No collections were found in this database.</p>
        ) : (
          <ul className="space-y-3">
            {schema.collections.map(({ name, fields }) => (
              <li key={name} className="card break-all">
                <h2 className="font-mono font-semibold text-dark-100">{name}</h2>
                {fields?.length ? (
                  <dl className="mt-3 space-y-2 text-sm">
                    {fields.map(field => (
                      <div key={field.name} className="flex flex-wrap gap-x-3">
                        <dt className="font-mono text-dark-200">{field.name}</dt>
                        <dd className="text-muted">{field.types.join(', ')}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-2 text-sm text-muted">
                    {fields ? 'No fields found in the sample.' : 'Field info unavailable.'}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const tableCount = schema.tables?.length || 0;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">
            {connection ? connection.connection_name : 'Database Schema'}
          </h1>
          <p className="text-dark-400 text-sm mt-1">
            {connection && <span className="font-mono">{connection.database_name} · </span>}
            {tableCount} table{tableCount === 1 ? '' : 's'}
            <span className="text-muted"> · </span>
            <span title={formatDateTime(lastSynced)} data-testid="last-synced">last synced {timeAgo(lastSynced)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          <Link to="/connections" className="btn-secondary">← Back</Link>
          {canRefresh && (
            <button onClick={handleRefresh} disabled={refreshing} className="btn-secondary disabled:opacity-50">
              {refreshing ? 'Refreshing...' : '↻ Refresh schema'}
            </button>
          )}
          {canAsk && (
            <Link to={`/chat?connection=${id}`} className="btn-primary">Query with AI</Link>
          )}
        </div>
      </div>

      {/* Toolbar */}
      {tableCount > 0 && (
        <div className="schema-toolbar">
          <input type="search" value={filter} onChange={e => setFilter(e.target.value)}
            placeholder="Filter tables or columns…" aria-label="Filter tables or columns"
            className="flex-1 max-w-sm bg-dark-800 border border-dark-600 rounded-xl px-4 py-2 text-sm
                       text-dark-200 placeholder:text-muted focus:border-primary-500 transition-all" />
          <button type="button" onClick={toggleAll} className="btn-secondary !text-xs">
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        </div>
      )}

      {/* Tables */}
      <div className="space-y-3">
        {tables.length === 0 && (
          <div className="card text-center py-10 text-sm text-dark-400">
            {tableCount === 0 ? 'No tables were found in this database.' : 'No tables match the filter.'}
          </div>
        )}
        {tables.map(table => {
          const pkCount = table.columns?.filter(c => c.is_primary_key).length || 0;
          const fkCount = table.columns?.filter(c => c.is_foreign_key).length || 0;
          return (
            <div key={table.name} className="card !p-0 overflow-hidden" data-testid="schema-table">
              <button onClick={() => toggle(table.name)} aria-expanded={!!expanded[table.name]}
                className="schema-heading">
                <div className="flex items-center gap-2 flex-wrap min-w-0 text-left">
                  <Icon name="database" className="text-primary-300" size={18} />
                  <span className="font-semibold text-dark-100 font-mono [overflow-wrap:anywhere] min-w-0">{table.name}</span>
                  <span className="schema-meta">{table.columns?.length || 0} columns</span>
                  {typeof table.row_count === 'number' && (
                    <span className="schema-meta" title="Approximate (pg statistics)">
                      ~{formatCount(table.row_count)} rows
                    </span>
                  )}
                  {pkCount > 0 && <span className="text-xs text-amber-400/80">{pkCount} PK</span>}
                  {fkCount > 0 && <span className="text-xs text-blue-400/80">{fkCount} FK</span>}
                </div>
                <span className={`text-dark-400 transition-transform ${expanded[table.name] ? 'rotate-180' : ''}`} aria-hidden="true">⌄</span>
              </button>
              {expanded[table.name] && (
                <div className="table-scroll border-t border-dark-700/50 animate-fade-in" tabIndex={0} role="region" aria-label={`${table.name} columns`}>
                  <table className="w-full min-w-[520px] text-sm"><caption className="sr-only">Columns in {table.name}</caption>
                    <thead><tr className="text-dark-400 text-xs uppercase">
                      <th scope="col" className="text-left px-5 py-3">Column</th>
                      <th scope="col" className="text-left px-5 py-3">Type</th>
                      <th scope="col" className="text-left px-5 py-3">Constraints</th>
                      <th scope="col" className="text-left px-5 py-3">References</th>
                    </tr></thead>
                    <tbody>{table.columns?.map((col, i) => (
                      <tr key={col.name} className={`border-t border-dark-700/30 hover:bg-dark-700/20 ${i % 2 === 0 ? 'bg-dark-800/30' : ''}`}>
                        <td className="px-5 py-2.5 font-mono text-dark-200 text-xs">{col.name}</td>
                        <td className="px-5 py-2.5 text-primary-400 font-mono text-xs">{col.type}</td>
                        <td className="px-5 py-2.5"><div className="flex gap-1.5 flex-wrap">
                          {col.is_primary_key && <span className="text-xs bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded-full">PK</span>}
                          {col.is_foreign_key && <span className="text-xs bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded-full">FK</span>}
                          {col.nullable === false && <span className="text-xs bg-dark-600 text-dark-300 px-2 py-0.5 rounded-full">NOT NULL</span>}
                        </div></td>
                        <td className="px-5 py-2.5 text-xs text-dark-400 font-mono">
                          {col.references_table ? `→ ${col.references_table}.${col.references_column}` : '—'}
                        </td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
