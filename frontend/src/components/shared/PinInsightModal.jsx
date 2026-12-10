import { useState } from 'react';
import Modal from './Modal';
import DismissibleAlert from './DismissibleAlert';
import { createInsight } from '../../services/insightService';
import { errorMessage } from '../../services/api';

// ═══════════════════════════════════════════════════════════
// PinInsightModal — asks for a title, then POST /api/insights
// ═══════════════════════════════════════════════════════════
// Saves { title, trace_id, chart_config } only — never result rows.
// onSaved(insight) after a successful save; errors stay in the dialog.

const CHART_LABEL = { kpi: 'KPI cards', line: 'line chart', bar: 'bar chart', pie: 'pie chart', table: 'table' };

export default function PinInsightModal({ traceId, chartConfig, defaultTitle = '', onSaved, onCancel }) {
  const [title, setTitle] = useState((defaultTitle || '').slice(0, 255));
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState('');

  const submit = async e => {
    e?.preventDefault();
    if (!title.trim()) { setError('Give the insight a title.'); return; }
    setBusy(true); setError('');
    try {
      const { data } = await createInsight({ title: title.trim(), trace_id: traceId, chart_config: chartConfig });
      onSaved?.(data.insight);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the insight.'));
      setBusy(false);
    }
  };

  return (
    <Modal title="Pin to Saved Insights" onClose={onCancel} busy={busy}
      footer={<>
        <button type="button" onClick={onCancel} disabled={busy} className="btn-secondary">Cancel</button>
        <button type="submit" form="pin-insight-form" disabled={busy} className="btn-primary disabled:opacity-50">
          {busy ? 'Saving...' : 'Save insight'}
        </button>
      </>}>
      <form id="pin-insight-form" onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="insight-title" className="block text-sm font-medium text-dark-300 mb-1.5">Title</label>
          <input id="insight-title" type="text" value={title} maxLength={255} data-dialog-initial-focus aria-describedby="pin-insight-description" aria-invalid={Boolean(error)}
            onChange={e => setTitle(e.target.value)}
            className="w-full bg-dark-900/80 border border-dark-600 rounded-xl px-4 py-2.5
                       text-dark-100 placeholder:text-muted focus:border-primary-500 transition-all"
            placeholder="e.g. Monthly revenue 2025" />
        </div>
        <p id="pin-insight-description" className="text-xs text-muted">
          Saves the query reference and the {CHART_LABEL[chartConfig?.type] || 'chart'} settings, never the
          result rows. Opening the insight re-runs the approved query, so everyone in the workspace sees fresh data.
        </p>
        {error && (
          <DismissibleAlert resetKey={error} onClose={() => setError('')} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">
            {error}
          </DismissibleAlert>
        )}
      </form>
    </Modal>
  );
}
