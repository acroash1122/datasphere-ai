import Icon from '../components/shared/Icon';
import { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useAuth, PERMISSIONS, ROLES } from '../context/AuthContext';
import { getInsights, deleteInsight } from '../services/insightService';
import { getConnections } from '../services/connectionService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import Toast, { useToast } from '../components/shared/Toast';
import DismissibleAlert from '../components/shared/DismissibleAlert';
import { formatDay } from '../components/shared/format';

// ═══════════════════════════════════════════════════════════
// Saved Insights (plan 6.4) — every role views; Analysts pin
// ═══════════════════════════════════════════════════════════
// Cards only hold the query reference + chart settings; opening one
// re-runs the approved query (InsightDetailPage).

const CHART_META = {
  kpi:   { label: 'KPI',   icon: 'chart' },
  line:  { label: 'Line',  icon: 'chart' },
  bar:   { label: 'Bar',   icon: 'chart' },
  pie:   { label: 'Pie',   icon: 'chart' },
  table: { label: 'Table', icon: 'chart' },
};

function readOrder(key) {
  try {
    const order = JSON.parse(localStorage.getItem(key));
    return Array.isArray(order) ? order.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export default function InsightsPage() {
  const { user } = useAuth();
  const key = JSON.stringify(['ds-insight-order', user?.workspace_id, user?.id]);
  return <InsightBoard key={key} storageKey={key} />;
}

function InsightBoard({ storageKey }) {
  const { user, can } = useAuth();
  const canPin = can(PERMISSIONS.INSIGHTS_PIN);
  const canAsk = can(PERMISSIONS.QUERY_ASK);

  const [insights, setInsights]   = useState([]);
  const [connNames, setConnNames] = useState({});
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState('');
  const [search, setSearch]       = useState('');
  const [order, setOrder] = useState(() => readOrder(storageKey));
  const [arranging, setArranging] = useState(false);
  const [dropTarget, setDropTarget] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const draggedId = useRef(null);
  const [deleting, setDeleting]   = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [toast, showToast, closeToast] = useToast();

  useEffect(() => {
    let active = true;
    Promise.allSettled([getInsights(), getConnections()])
      .then(([insRes, connRes]) => {
        if (!active) return;
        if (insRes.status === 'fulfilled') setInsights(insRes.value.data.insights || []);
        else setError(errorMessage(insRes.reason, 'Failed to load saved insights.'));
        if (connRes.status === 'fulfilled') {
          setConnNames(Object.fromEntries((connRes.value.data.connections || []).map(c => [c.id, c.connection_name])));
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  // Contract: Admin deletes any insight, Analysts only their own, Viewers none
  const canDelete = (insight) =>
    canPin && (user?.role === ROLES.ADMIN || insight.created_by === user?.id);

  const ordered = useMemo(() => {
    const rank = new Map(order.map((id, index) => [id, index]));
    return [...insights].sort((a, b) =>
      (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0);
  }, [insights, order]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(i =>
      [i.title, i.question, i.created_by_name].some(v => String(v || '').toLowerCase().includes(q)));
  }, [ordered, search]);

  const moveInsight = (id, targetId) => {
    const ids = ordered.map(insight => insight.id);
    const from = ids.indexOf(id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    setOrder(ids);
    const message = `${ordered[from].title} moved to position ${to + 1} of ${ids.length}.`;
    try {
      localStorage.setItem(storageKey, JSON.stringify(ids));
      setAnnouncement(message);
    } catch {
      setAnnouncement(`${message} This browser could not save the order.`);
    }
  };

  const endDrag = () => {
    draggedId.current = null;
    setDropTarget(null);
  };

  const handleDelete = async () => {
    setDeleteBusy(true); setDeleteError('');
    try {
      await deleteInsight(deleting.id);
      setInsights(prev => prev.filter(i => i.id !== deleting.id));
      showToast(`Deleted "${deleting.title}"`);
      setDeleting(null);
    } catch (err) {
      setDeleteError(errorMessage(err, 'Could not delete the insight.'));
    } finally {
      setDeleteBusy(false);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-96">
      <LoadingSpinner size="lg" text="Loading saved insights..." />
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in">
      <header className="dashboard-header">
        <div>
          <p className="dashboard-context"><Icon name="chart" size={16} /> Analytics dashboard</p>
          <h1>Saved Insights</h1>
          <p>Open a saved chart to run its approved query on live data.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/dashboard" className="btn-secondary">Browse dashboards</Link>
          {canAsk && <Link to="/chat" className="btn-primary"><Icon name="chat" size={17} /> Ask a question</Link>}
        </div>
      </header>

      {!error && insights.length > 0 && (
        <div className="dashboard-toolbar">
          <div>
            <h2 className="font-semibold text-dark-100">Workspace library</h2>
            <p className="text-xs text-muted">{visible.length} of {insights.length} insights</p>
          </div>
          <div className="dashboard-tools">
            <input type="search" value={search}
              onChange={e => { setSearch(e.target.value); setArranging(false); endDrag(); }}
              placeholder="Search insights…" aria-label="Search insights" className="input-field" />
            {insights.length > 1 && <button type="button" className="btn-secondary" aria-pressed={arranging}
              disabled={!!search.trim()} onClick={() => { setArranging(!arranging); endDrag(); }}>
              {arranging ? 'Done' : 'Reorder cards'}
            </button>}
          </div>
        </div>
      )}
      {arranging && <p className="dashboard-hint">Drag a card by its handle, or use the move buttons. Order is saved in this browser.</p>}
      <p className="sr-only" role="status">{announcement}</p>

      {error && (
        <DismissibleAlert resetKey={error} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">
          {error}
        </DismissibleAlert>
      )}

      {!error && insights.length === 0 ? (
        <div className="card text-center py-16">
          <div className="empty-icon mx-auto"><Icon name="bookmark" size={26} /></div>
          <h3 className="text-lg font-semibold text-dark-200 mb-2">No saved insights yet</h3>
          <p className="text-dark-400 text-sm max-w-md mx-auto">
            {canAsk
              ? <>Ask a question in <Link to="/chat" className="text-primary-400 hover:text-primary-300">AI Chat</Link> and use “Pin to insights” on a chart.</>
              : 'When an Analyst or Administrator pins a chart, it will appear here.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 items-start gap-4">
          {visible.map((insight, index) => {
            const meta = CHART_META[insight.chart_config?.type] || CHART_META.table;
            return (
              <article key={insight.id}
                className={`card insight-library-card group ${dropTarget === insight.id ? 'insight-drop-target' : ''}`}
                data-testid="insight-card"
                onDragOver={arranging ? event => {
                  if (!draggedId.current) return;
                  event.preventDefault();
                  setDropTarget(insight.id);
                } : undefined}
                onDrop={arranging ? event => {
                  if (!draggedId.current) return;
                  event.preventDefault();
                  moveInsight(draggedId.current, insight.id);
                  endDrag();
                } : undefined}>
                <div className="insight-card-top">
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
                    <Icon name={meta.icon} size={16} className="text-primary-300" /> {meta.label}
                  </span>
                  {arranging && <div className="insight-sort-actions">
                    <span className="insight-grip" draggable aria-hidden="true"
                      onDragStart={event => {
                        draggedId.current = insight.id;
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', 'saved-insight');
                      }} onDragEnd={endDrag}>⠿</span>
                    <button type="button" className="icon-button" disabled={index === 0}
                      aria-label={`Move ${insight.title} earlier`}
                      onClick={() => moveInsight(insight.id, visible[index - 1].id)}>↑</button>
                    <button type="button" className="icon-button" disabled={index === visible.length - 1}
                      aria-label={`Move ${insight.title} later`}
                      onClick={() => moveInsight(insight.id, visible[index + 1].id)}>↓</button>
                  </div>}
                </div>
                <h3 className="font-semibold text-dark-100 [overflow-wrap:anywhere]">
                  <Link to={`/insights/${insight.id}`} aria-label={`Open ${insight.title}`}>{insight.title}</Link>
                </h3>
                <details className="insight-card-details">
                  <summary aria-label={`Details for ${insight.title}`}>
                    Details <Icon name="chevronDown" size={15} />
                  </summary>
                  <div className="insight-card-footer">
                    {insight.question && <p className="text-sm text-dark-300">“{insight.question}”</p>}
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p>by <span className="text-dark-300">{insight.created_by_name || 'Unknown'}</span> · {formatDay(insight.created_at)}</p>
                        {connNames[insight.connection_id] && <p className="mt-0.5">on {connNames[insight.connection_id]}</p>}
                      </div>
                      {canDelete(insight) && (
                        <button type="button" onClick={() => { setDeleteError(''); setDeleting(insight); }}
                          className="connection-action text-red-400">
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </details>
              </article>
            );
          })}
          {visible.length === 0 && (
            <p className="text-sm text-muted col-span-full">No insights match “{search}”.</p>
          )}
        </div>
      )}

      {deleting && (
        <ConfirmDialog title="Delete insight?"
          message={`“${deleting.title}” will be removed for everyone in the workspace.`}
          confirmLabel="Delete insight" busy={deleteBusy} error={deleteError}
          onConfirm={handleDelete} onCancel={() => setDeleting(null)} />
      )}

      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
