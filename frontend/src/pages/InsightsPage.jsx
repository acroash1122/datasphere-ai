import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuth, PERMISSIONS, ROLES } from '../context/AuthContext';
import { getInsights, deleteInsight } from '../services/insightService';
import { getConnections } from '../services/connectionService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import ConfirmDialog from '../components/shared/ConfirmDialog';
import Toast, { useToast } from '../components/shared/Toast';
import { formatDay } from '../components/shared/format';

// ═══════════════════════════════════════════════════════════
// Saved Insights (plan 6.4) — every role views; Editors pin
// ═══════════════════════════════════════════════════════════
// Cards only hold the query reference + chart settings; opening one
// re-runs the approved query (InsightDetailPage).

const CHART_META = {
  kpi:   { label: 'KPI',   icon: '🔢' },
  line:  { label: 'Line',  icon: '📈' },
  bar:   { label: 'Bar',   icon: '📊' },
  pie:   { label: 'Pie',   icon: '🥧' },
  table: { label: 'Table', icon: '📋' },
};

export default function InsightsPage() {
  const { user, can } = useAuth();
  const canPin = can(PERMISSIONS.INSIGHTS_PIN);
  const canAsk = can(PERMISSIONS.QUERY_ASK);

  const [insights, setInsights]   = useState([]);
  const [connNames, setConnNames] = useState({});
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState('');
  const [search, setSearch]       = useState('');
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

  // Contract: Admin deletes any insight, Editors only their own, Viewers none
  const canDelete = (insight) =>
    canPin && (user?.role === ROLES.ADMIN || insight.created_by === user?.id);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return insights;
    return insights.filter(i =>
      [i.title, i.question, i.created_by_name].some(v => String(v || '').toLowerCase().includes(q)));
  }, [insights, search]);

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
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">Saved Insights</h1>
          <p className="text-dark-400 text-sm mt-1">
            Charts pinned by your team. Opening one re-runs its approved query on live data.
          </p>
        </div>
        {insights.length > 0 && (
          <input type="search" value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search insights…" aria-label="Search insights"
            className="w-64 bg-dark-800 border border-dark-600 rounded-xl px-4 py-2 text-sm text-dark-200
                       placeholder-dark-500 focus:border-primary-500 transition-all" />
        )}
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3" role="alert">
          {error}
        </div>
      )}

      {!error && insights.length === 0 ? (
        <div className="card text-center py-16">
          <div className="text-5xl mb-4">📌</div>
          <h3 className="text-lg font-semibold text-dark-200 mb-2">No saved insights yet</h3>
          <p className="text-dark-400 text-sm max-w-md mx-auto">
            {canAsk
              ? <>Ask a question in <Link to="/chat" className="text-primary-400 hover:text-primary-300">AI Chat</Link> and use “Pin to insights” on a chart.</>
              : 'When an Editor or Administrator pins a chart, it will appear here.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visible.map(insight => {
            const meta = CHART_META[insight.chart_config?.type] || CHART_META.table;
            return (
              <div key={insight.id} className="card relative flex flex-col gap-3 group" data-testid="insight-card">
                <Link to={`/insights/${insight.id}`} className="absolute inset-0 rounded-2xl" aria-label={`Open ${insight.title}`} />
                <div className="flex items-start justify-between gap-3">
                  <h3 className="font-semibold text-dark-100 group-hover:text-primary-400 transition-colors">
                    {insight.title}
                  </h3>
                  <span className="text-xs bg-dark-700 text-dark-300 px-2 py-0.5 rounded-full flex-shrink-0">
                    <span aria-hidden="true">{meta.icon}</span> {meta.label}
                  </span>
                </div>
                {insight.question && (
                  <p className="text-sm text-dark-400 line-clamp-2">“{insight.question}”</p>
                )}
                <div className="mt-auto flex items-end justify-between gap-2 text-xs text-dark-500">
                  <div>
                    <p>by <span className="text-dark-300">{insight.created_by_name || 'Unknown'}</span> · {formatDay(insight.created_at)}</p>
                    {connNames[insight.connection_id] && <p className="mt-0.5">on {connNames[insight.connection_id]}</p>}
                  </div>
                  {canDelete(insight) && (
                    <button type="button" onClick={() => { setDeleteError(''); setDeleting(insight); }}
                      className="relative z-10 text-xs px-2.5 py-1 rounded-lg border text-dark-500 border-dark-700
                                 hover:text-red-400 hover:border-red-500/20 transition-all">
                      Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {visible.length === 0 && (
            <p className="text-sm text-dark-500 col-span-full">No insights match “{search}”.</p>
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
