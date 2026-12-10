import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getAuditEvents, getTrace, exportAuditCsv } from '../services/auditService';
import { getUsers } from '../services/userService';
import { errorMessage } from '../services/api';
import LoadingSpinner from '../components/shared/LoadingSpinner';
import Drawer from '../components/shared/Drawer';
import Toast, { useToast } from '../components/shared/Toast';
import DismissibleAlert from '../components/shared/DismissibleAlert';
import { formatDateTime } from '../components/shared/format';

// ═══════════════════════════════════════════════════════════
// Audit log viewer (plan 6.5, Admin only)
// ═══════════════════════════════════════════════════════════
// Filterable, paginated view of the append-only audit_events table.
// Clicking a trace id opens its full journey
// (prompt → intent → plan → SQL → validation → execution).

const PAGE_SIZE = 50;

// API_CONTRACT §2 event types
const EVENT_TYPES = [
  'QUESTION', 'INTENT', 'PLAN', 'GENERATED', 'VALIDATED', 'CORRECTED', 'BLOCKED', 'CLARIFY',
  'PIPELINE_FAILED', 'EXECUTED', 'EXEC_FAILED', 'RERUN', 'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOCKOUT',
  'ROLE_CHANGED', 'USER_CREATED', 'USER_DELETED', 'USER_STATUS_CHANGED', 'CONNECTION_CREATED',
  'CONNECTION_UPDATED', 'CONNECTION_DELETED', 'SCHEMA_REFRESHED', 'INSIGHT_SAVED', 'INSIGHT_DELETED',
  'WORKSPACE_CREATED',
  'INVITATION_CREATED', 'INVITATION_RESENT', 'INVITATION_REVOKED', 'INVITATION_ACCEPTED',
  'INVITATION_EMAIL_ACCEPTED', 'INVITATION_EMAIL_FAILED',
];
const SEVERITIES = ['INFO', 'WARN', 'SECURITY', 'ERROR'];

const SEVERITY_STYLE = {
  INFO:     'text-sky-300 bg-sky-500/10 border-sky-500/20',
  WARN:     'text-amber-300 bg-amber-500/10 border-amber-500/30',
  SECURITY: 'text-red-300 bg-red-500/15 border-red-500/40 font-semibold',
  ERROR:    'text-orange-300 bg-orange-500/10 border-orange-500/30',
};

// Human labels for the pipeline journey
const STAGE_LABEL = {
  QUESTION: 'Prompt', INTENT: 'Intent', PLAN: 'Join plan', GENERATED: 'SQL generated',
  VALIDATED: 'Validation', CORRECTED: 'Self-correction', BLOCKED: 'Blocked', CLARIFY: 'Clarification',
  PIPELINE_FAILED: 'Pipeline failed', EXECUTED: 'Execution', EXEC_FAILED: 'Execution failed', RERUN: 'Re-run',
};

const EMPTY_FILTERS = { event_type: '', severity: '', user_id: '', from: '', to: '', trace_id: '' };

function SeverityChip({ severity }) {
  return (
    <span className={`inline-flex text-[11px] px-2 py-0.5 rounded-full border ${SEVERITY_STYLE[severity] || SEVERITY_STYLE.INFO}`}
          data-testid="severity-chip">
      {severity || 'INFO'}
    </span>
  );
}

// One-line hint of what an event was about (never row data — the backend
// never stores it).
function payloadSummary(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const pick = payload.question || payload.prompt || payload.message || payload.error
    || payload.sql || payload.reason || payload.title || payload.email || payload.connection_name
    || (payload.status ? `status ${payload.status}` : '');
  if (pick) return String(pick);
  const keys = Object.keys(payload);
  return keys.length ? JSON.stringify(payload) : '';
}

// Date inputs are local days; the API takes ISO timestamps.
function toApiParams(filters, page) {
  const params = { ...filters, page, limit: PAGE_SIZE };
  params.from = filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : '';
  params.to   = filters.to   ? new Date(`${filters.to}T23:59:59.999`).toISOString() : '';
  params.trace_id = filters.trace_id.trim();
  return params;
}

// ── Trace journey drawer ─────────────────────────────────────────────────────
function TraceDrawer({ traceId, onClose }) {
  const [events, setEvents]   = useState(null);
  const [error, setError]     = useState('');

  useEffect(() => {
    let active = true;
    setEvents(null); setError('');
    getTrace(traceId)
      .then(({ data }) => { if (active) setEvents(data.events || []); })
      .catch(err => { if (active) setError(errorMessage(err, 'Failed to load the trace.')); });
    return () => { active = false; };
  }, [traceId]);

  const question = events?.find(e => e.payload?.question || e.payload?.prompt);
  const last = events?.length ? events[events.length - 1] : null;
  const totalLatency = events?.reduce((s, e) => s + (typeof e.latency_ms === 'number' ? e.latency_ms : 0), 0) || 0;

  return (
    <Drawer title="Trace journey" subtitle={traceId} onClose={onClose}>
      {error && (
        <DismissibleAlert resetKey={`${traceId}:${error}`} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">{error}</DismissibleAlert>
      )}
      {!events && !error && <div className="py-16"><LoadingSpinner text="Loading trace..." /></div>}
      {events && events.length === 0 && <p className="text-sm text-dark-400">No events recorded for this trace.</p>}
      {events && events.length > 0 && (
        <div className="space-y-5" data-testid="trace-journey">
          {/* Summary */}
          <div className="rounded-xl bg-dark-800/60 border border-dark-700/50 px-4 py-3 space-y-1.5 text-sm">
            {question && (
              <p className="text-dark-200">“{question.payload.question || question.payload.prompt}”</p>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-dark-400">
              <span>{events.length} event{events.length === 1 ? '' : 's'}</span>
              {last && <span>Outcome <span className="text-dark-200 font-medium">{STAGE_LABEL[last.event_type] || last.event_type}</span></span>}
              {totalLatency > 0 && <span>{totalLatency.toLocaleString('en-US')} ms in stages</span>}
              {events[0].user_name && <span>by {events[0].user_name}</span>}
            </div>
          </div>

          {/* Ordered journey */}
          <ol className="relative border-l border-dark-700 ml-2 space-y-5">
            {events.map((e, i) => (
              <li key={e.id ?? i} className="pl-5 relative" data-testid="trace-event">
                <span className={`absolute -left-[7px] top-1 w-3 h-3 rounded-full border-2 border-dark-900
                  ${e.severity === 'SECURITY' ? 'bg-red-400' : e.severity === 'ERROR' ? 'bg-orange-400'
                    : e.severity === 'WARN' ? 'bg-amber-400' : 'bg-primary-400'}`} />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted font-mono">{i + 1}.</span>
                  <span className="text-sm font-semibold text-dark-100">{STAGE_LABEL[e.event_type] || e.event_type}</span>
                  <span className="text-[11px] font-mono text-muted">{e.event_type}</span>
                  <SeverityChip severity={e.severity} />
                  {typeof e.latency_ms === 'number' && <span className="text-xs text-muted">{e.latency_ms.toLocaleString('en-US')} ms</span>}
                  <span className="text-xs text-muted ml-auto">{formatDateTime(e.created_at)}</span>
                </div>
                {e.payload?.sql && (
                  <pre className="mt-2 bg-dark-950 border border-dark-700/50 rounded-lg p-2.5 text-xs text-blue-300 font-mono whitespace-pre-wrap">{e.payload.sql}</pre>
                )}
                {e.payload && Object.keys(e.payload).length > 0 && (
                  <details className="mt-2" open={e.event_type === 'BLOCKED' || e.severity === 'SECURITY'}>
                    <summary className="cursor-pointer text-xs text-muted hover:text-dark-300">Payload</summary>
                    <pre className="mt-1 bg-dark-950/70 border border-dark-700/50 rounded-lg p-2.5 text-xs text-dark-300 font-mono whitespace-pre-wrap break-all"
                         data-testid="trace-payload">{JSON.stringify(e.payload, null, 2)}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
    </Drawer>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AuditPage() {
  const [searchParams] = useSearchParams();
  const initialTrace = searchParams.get('trace_id') || '';

  const [draft, setDraft]       = useState({ ...EMPTY_FILTERS, trace_id: initialTrace });
  const [filters, setFilters]   = useState({ ...EMPTY_FILTERS, trace_id: initialTrace });
  const [page, setPage]         = useState(1);
  const [data, setData]         = useState({ events: [], total: 0 });
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState('');
  const [users, setUsers]       = useState([]);
  const [openTrace, setOpenTrace] = useState(initialTrace || null);
  const [exporting, setExporting] = useState(false);
  const [toast, showToast, closeToast] = useToast();

  useEffect(() => {
    getUsers().then(({ data: d }) => setUsers(d.users || [])).catch(() => setUsers([]));
  }, []);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const { data: d } = await getAuditEvents(toApiParams(filters, page));
      setData({ events: d.events || [], total: d.total ?? (d.events || []).length });
    } catch (err) {
      setError(errorMessage(err, 'Failed to load the audit log.'));
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => { load(); }, [load]);

  const setField = (e) => setDraft(d => ({ ...d, [e.target.name]: e.target.value }));
  const apply = (e) => { e?.preventDefault(); setPage(1); setFilters({ ...draft }); };
  const reset = () => { setDraft(EMPTY_FILTERS); setFilters(EMPTY_FILTERS); setPage(1); };
  const quickSecurity = () => {
    const next = { ...draft, severity: 'SECURITY' };
    setDraft(next); setFilters(next); setPage(1);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const params = toApiParams(filters, 1);
      delete params.page; delete params.limit;
      const name = await exportAuditCsv(params);
      showToast(`Exported ${name}`);
    } catch (err) {
      showToast(errorMessage(err, 'Export failed.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const pageCount = Math.max(1, Math.ceil((data.total || 0) / PAGE_SIZE));
  const first = data.total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastRow = Math.min(page * PAGE_SIZE, data.total || 0);
  const activeFilters = Object.values(filters).some(Boolean);

  const inputCls = `w-full bg-dark-900/80 border border-dark-600 rounded-lg px-3 py-2 text-sm
                    text-dark-100 placeholder:text-muted focus:border-primary-500 transition-all`;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">Audit Log</h1>
          <p className="text-dark-400 text-sm mt-1">
            Append-only record of every question, validation, execution and admin action in this workspace
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={quickSecurity} className="btn-secondary !text-red-300">Security events</button>
          <button type="button" onClick={handleExport} disabled={exporting} className="btn-primary disabled:opacity-50">
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {/* Filters */}
      <form onSubmit={apply} className="card !p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6 gap-3 items-end" data-testid="audit-filters">
        <div>
          <label htmlFor="f-event" className="block text-xs text-dark-400 mb-1">Event type</label>
          <select id="f-event" name="event_type" value={draft.event_type} onChange={setField} className={inputCls}>
            <option value="">All events</option>
            {EVENT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="f-severity" className="block text-xs text-dark-400 mb-1">Severity</label>
          <select id="f-severity" name="severity" value={draft.severity} onChange={setField} className={inputCls}>
            <option value="">All</option>
            {SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="f-user" className="block text-xs text-dark-400 mb-1">User</label>
          <select id="f-user" name="user_id" value={draft.user_id} onChange={setField} className={inputCls}>
            <option value="">Everyone</option>
            {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="f-from" className="block text-xs text-dark-400 mb-1">From</label>
          <input id="f-from" type="date" name="from" value={draft.from} onChange={setField} className={inputCls} />
        </div>
        <div>
          <label htmlFor="f-to" className="block text-xs text-dark-400 mb-1">To</label>
          <input id="f-to" type="date" name="to" value={draft.to} onChange={setField} className={inputCls} />
        </div>
        <div>
          <label htmlFor="f-trace" className="block text-xs text-dark-400 mb-1">Trace ID</label>
          <input id="f-trace" type="text" name="trace_id" value={draft.trace_id} onChange={setField}
                 placeholder="uuid" className={`${inputCls} font-mono`} />
        </div>
        <div className="col-span-1 sm:col-span-2 xl:col-span-3 2xl:col-span-6 flex justify-end gap-3">
          {activeFilters && <button type="button" onClick={reset} className="btn-secondary !py-2">Reset</button>}
          <button type="submit" className="btn-primary !py-2">Apply filters</button>
        </div>
      </form>

      {error && (
        <DismissibleAlert resetKey={error} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3">{error}</DismissibleAlert>
      )}

      {/* Table */}
      <div className="card !p-0 overflow-hidden">
        <div className="px-6 py-3 border-b border-dark-700/50 flex items-center justify-between text-xs text-dark-400">
          <span data-testid="audit-range">
            {data.total ? `Showing ${first.toLocaleString('en-US')}–${lastRow.toLocaleString('en-US')} of ${data.total.toLocaleString('en-US')}` : 'No events'}
          </span>
          {loading && <span className="animate-pulse">Loading…</span>}
        </div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit events">
          <table className="w-full min-w-[840px] text-sm"><caption className="sr-only">Workspace audit events</caption>
            <thead>
              <tr className="border-b border-dark-700/40">
                {['Time', 'Event', 'Severity', 'User', 'Trace', 'Latency', 'Details'].map(h => (
                  <th scope="col" key={h} className="text-left px-4 py-3 text-xs font-semibold text-dark-400 uppercase tracking-wider whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-700/20">
              {data.events.map(e => (
                <tr key={e.id} className={`hover:bg-dark-800/30 ${e.severity === 'SECURITY' ? 'bg-red-500/5' : ''}`}
                    data-testid="audit-row">
                  <td className="px-4 py-2.5 text-xs text-dark-400 whitespace-nowrap">{formatDateTime(e.created_at)}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-dark-200 whitespace-nowrap">{e.event_type}</td>
                  <td className="px-4 py-2.5"><SeverityChip severity={e.severity} /></td>
                  <td className="px-4 py-2.5 text-xs text-dark-300 whitespace-nowrap">{e.user_name || (e.user_id ? 'Unknown' : 'System')}</td>
                  <td className="px-4 py-2.5">
                    {e.trace_id ? (
                      <button type="button" onClick={() => setOpenTrace(e.trace_id)} title={e.trace_id}
                        className="font-mono text-xs text-primary-400 hover:text-primary-300 hover:underline">
                        {e.trace_id.slice(0, 8)}…
                      </button>
                    ) : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-dark-400 whitespace-nowrap">
                    {typeof e.latency_ms === 'number' ? `${e.latency_ms.toLocaleString('en-US')} ms` : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-dark-400 max-w-md truncate" title={payloadSummary(e.payload)}>
                    {payloadSummary(e.payload) || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && data.events.length === 0 && !error && (
          <div className="text-center py-12 text-dark-400 text-sm">
            {activeFilters ? 'No events match these filters.' : 'No audit events yet.'}
          </div>
        )}
        {pageCount > 1 && (
          <div className="px-6 py-3 border-t border-dark-700/50 flex items-center justify-end gap-3 text-xs text-dark-400">
            <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1 || loading}
              className="px-3 py-1.5 rounded-lg border border-dark-600 hover:bg-dark-700 disabled:opacity-40">Previous</button>
            <span>Page {page} of {pageCount}</span>
            <button type="button" onClick={() => setPage(p => Math.min(pageCount, p + 1))} disabled={page >= pageCount || loading}
              className="px-3 py-1.5 rounded-lg border border-dark-600 hover:bg-dark-700 disabled:opacity-40">Next</button>
          </div>
        )}
      </div>

      {openTrace && <TraceDrawer traceId={openTrace} onClose={() => setOpenTrace(null)} />}
      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
