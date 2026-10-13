import { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { getInsight } from '../services/insightService';
import { rerunQuery } from '../services/askService';
import { errorMessage } from '../services/api';
import ChartView from '../components/charts/ChartView';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import { formatDateTime, formatDay } from '../components/shared/format';

// ═══════════════════════════════════════════════════════════
// Saved insight — re-runs the approved query, shows the saved chart
// ═══════════════════════════════════════════════════════════
// POST /api/queries/:traceId/rerun (insights:view, so Viewers can open
// what an Editor pinned). The server re-reads the approved SQL from the
// audit trail; nothing the client sends is executed.

export default function InsightDetailPage() {
  const { id } = useParams();
  const [insight, setInsight]   = useState(null);
  const [loadError, setLoadError] = useState('');
  const [run, setRun]           = useState(null);    // rerun response + ranAt
  const [running, setRunning]   = useState(false);
  const [runError, setRunError] = useState('');

  const rerun = useCallback(async (traceId) => {
    setRunning(true); setRunError('');
    try {
      const { data } = await rerunQuery(traceId);
      setRun({ ...data, ranAt: new Date().toISOString() });
    } catch (err) {
      setRunError(errorMessage(err, 'Could not re-run this insight.'));
    } finally {
      setRunning(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    setInsight(null); setRun(null); setLoadError('');
    getInsight(id)
      .then(({ data }) => {
        if (!active) return;
        setInsight(data.insight);
        rerun(data.insight.trace_id);
      })
      .catch(err => { if (active) setLoadError(errorMessage(err, 'Insight not found.')); });
    return () => { active = false; };
  }, [id, rerun]);

  if (loadError) return (
    <div className="card text-center py-16">
      <p className="text-red-400 mb-4">{loadError}</p>
      <Link to="/insights" className="btn-secondary">← Back to Saved Insights</Link>
    </div>
  );
  if (!insight) return (
    <div className="flex items-center justify-center h-96"><LoadingSpinner size="lg" text="Loading insight..." /></div>
  );

  const result = run?.result;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link to="/insights" className="text-xs text-dark-500 hover:text-dark-300">← Saved Insights</Link>
          <h1 className="text-2xl font-bold text-dark-100 mt-1">{insight.title}</h1>
          {insight.question && <p className="text-dark-400 text-sm mt-1">“{insight.question}”</p>}
          <p className="text-xs text-dark-500 mt-2">
            Pinned by <span className="text-dark-300">{insight.created_by_name || 'Unknown'}</span> on {formatDay(insight.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {run?.ranAt && (
            <span className="text-xs text-dark-500" data-testid="last-run">
              Last run {formatDateTime(run.ranAt)}
            </span>
          )}
          <button type="button" onClick={() => rerun(insight.trace_id)} disabled={running}
            className="btn-secondary disabled:opacity-50">
            {running ? 'Running...' : '↻ Run again'}
          </button>
        </div>
      </div>

      <div className="card space-y-4">
        {running && !result && (
          <div className="py-16"><LoadingSpinner size="lg" text="Re-running the approved query..." /></div>
        )}

        {runError && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3" role="alert">
            {runError}
          </div>
        )}

        {result && (
          <div className={running ? 'opacity-60 transition-opacity' : ''}>
            <ChartView
              key={run.trace_id || run.ranAt}
              columns={result.columns}
              rows={result.rows}
              rowCount={result.rowCount}
              durationMs={result.durationMs}
              truncated={result.truncated}
              question={insight.question || insight.title}
              initialChart={insight.chart_config}
              readOnly
            />
          </div>
        )}

        {run?.sql && (
          <details className="group">
            <summary className="cursor-pointer text-xs font-semibold text-dark-400 uppercase tracking-wider hover:text-dark-200">
              Approved SQL
            </summary>
            <pre className="mt-2 bg-dark-950 rounded-xl p-4 border border-dark-700/50 text-blue-300 font-mono text-sm
                            whitespace-pre-wrap leading-relaxed" data-testid="insight-sql">{run.sql}</pre>
          </details>
        )}

        {(run?.trace_id || insight.trace_id) && (
          <p className="text-[11px] text-dark-600 font-mono">
            source trace {run?.source_trace_id || insight.trace_id}{run?.trace_id ? ` · run ${run.trace_id}` : ''}
          </p>
        )}
      </div>
    </div>
  );
}
