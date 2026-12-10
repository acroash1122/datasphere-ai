import { useState } from 'react';
import ChartView from '../charts/ChartView';
import ValidationPanel from './ValidationPanel';
import Icon from '../shared/Icon';
import DismissibleAlert from '../shared/DismissibleAlert';

// ═══════════════════════════════════════════════════════════
// QueryResultCard — renders one POST /api/ask response
// ═══════════════════════════════════════════════════════════
// Status-specific rendering (API_CONTRACT §3):
//   EXECUTED                    → SQL + validation panel + chart/data
//   CLARIFY                     → amber clarification prompt
//   BLOCKED                     → red "Blocked for safety" + reason
//   FAILED / EXEC_FAILED / ERROR → message (+ "Refresh schema" when suggest_refresh)
//
// Props:
//   response          the /api/ask JSON
//   onPin(chartConfig, response)  optional; shows "Pin to insights" (Admin/Editor)
//   onRefreshSchema(response)     optional; shows "Refresh schema" when suggested
//   readOnly          hides chart override + pin (e.g. Viewer pages)

function SqlBlock({ sql, approved }) {
  if (!sql) return null;
  return (
    <div className="bg-dark-950 rounded-xl p-4 border border-dark-700/50">
      <p className="text-xs text-primary-400 font-mono mb-2 flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${approved ? 'bg-green-400' : 'bg-dark-500'}`} />
        {approved ? 'READ-ONLY SQL — validated and executed' : 'Last attempted SQL — not executed'}
      </p>
      <pre className="text-blue-300 font-mono text-sm whitespace-pre-wrap leading-relaxed" data-testid="sql">{sql}</pre>
    </div>
  );
}

// Also used by InsightDetailPage (a re-run that hit a changed schema)
export function RefreshButton({ onRefresh }) {
  const [state, setState] = useState('idle'); // idle | busy | done | error
  const click = async () => {
    setState('busy');
    try { await onRefresh(); setState('done'); } catch { setState('error'); }
  };
  return (
    <button type="button" onClick={click} disabled={state === 'busy' || state === 'done'}
      className="btn-secondary !px-3 !py-1.5 !text-xs !rounded-lg mt-3 disabled:opacity-60 disabled:cursor-not-allowed">
      {state === 'busy' ? 'Refreshing...' : state === 'done' ? 'Schema refreshed — ask again'
        : state === 'error' ? 'Refresh failed — retry' : 'Refresh schema'}
    </button>
  );
}

export default function QueryResultCard({ response, onPin, onRefreshSchema, readOnly = false, initialChart, onChartChange }) {
  if (!response) return null;
  const {
    status, question, intent, plan, sql, validation, attempts = [], reasoning_trace: reasoningTrace = [],
    clarify_message: clarifyMessage, message, result, trace_id: traceId, suggest_refresh: suggestRefresh,
    error,
  } = response;

  const panel = (validation || attempts.length > 0) && (
    <ValidationPanel validation={validation} attempts={attempts} intent={intent} plan={plan}
      reasoningTrace={reasoningTrace} />
  );
  const query = response.query;
  const mongoArgs = query?.language === 'mongodb' && status === 'EXECUTED'
    ? query.operation === 'aggregate' ? query.pipeline
      : query.operation === 'countDocuments' ? query.filter : null
    : null;
  const details = (sql || panel || mongoArgs) && <details className="technical-details">
    <summary>Query details <span className="text-xs text-muted ml-2">{mongoArgs ? 'MongoDB operation' : 'SQL and validation'}</span></summary>
    <div className="technical-body">
      <SqlBlock sql={sql} approved={status === 'EXECUTED'} />
      {mongoArgs && (
        <div className="bg-dark-950 rounded-xl p-4 border border-dark-700/50">
          <p className="text-xs text-primary-400 font-mono mb-2">MongoDB · read-only operation executed</p>
          <pre className="text-blue-300 font-mono text-sm whitespace-pre-wrap break-words" data-testid="mongo-query">
            {JSON.stringify({ collection: query.collection, operation: query.operation,
              ...(query.operation === 'aggregate' ? { pipeline: mongoArgs } : { filter: mongoArgs }),
            }, null, 2)}
          </pre>
        </div>
      )}
      {panel}
    </div>
  </details>;

  let body;
  if (status === 'EXECUTED') {
    body = (<>
      <div className="answer-verdict" role="status"><Icon name="check" size={18} />Answer ready <span className="text-xs font-normal text-muted ml-auto">Read-only query</span></div>
      {result?.snapshot_truncated && <p className="text-amber-300 text-xs">This saved snapshot contains only part of the original result.</p>}
      {response.execution?.completed_at && <p className="text-xs text-muted">Saved result from {new Date(response.execution.completed_at).toLocaleString()}</p>}
      {result?.kind === 'documents' ? <pre className="text-sm overflow-auto max-h-96 whitespace-pre-wrap" data-testid="document-results">
        {JSON.stringify(result.documents, null, 2)}
      </pre> : result && (
        <ChartView
          initialChart={initialChart}
          onChartChange={onChartChange}
          columns={result.columns}
          rows={result.rows}
          rowCount={result.rowCount}
          durationMs={result.durationMs}
          truncated={result.truncated}
          question={question}
          readOnly={readOnly}
          onPin={onPin && !readOnly ? chart => onPin(chart, response) : undefined}
        />
      )}
      {details}
    </>);
  } else if (status === 'CLARIFY') {
    body = (
      <DismissibleAlert resetKey={`${traceId}:${clarifyMessage || message}`} className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3" data-testid="clarify" role="status">
        <p className="font-semibold text-amber-400 text-sm mb-1">Need clarification</p>
        <p className="text-amber-300/80 text-sm">{clarifyMessage || message || 'Could you rephrase the question with more detail?'}</p>
      </DismissibleAlert>
    );
  } else if (status === 'BLOCKED') {
    const reason = validation?.errors?.length ? validation.errors.join('; ') : message;
    body = (<>
      <DismissibleAlert resetKey={`${traceId}:${reason}`} className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3" data-testid="blocked">
        <p className="font-semibold text-red-400 text-sm mb-1">Blocked for safety</p>
        {reason && <p className="text-red-300/80 text-sm">{reason}</p>}
        <p className="text-red-300 text-xs mt-2">Nothing was executed. DataSphere only runs read-only queries.</p>
      </DismissibleAlert>
      {details}
    </>);
  } else if (status === 'PENDING') {
    body = <p className="text-sm text-dark-300" role="status">Your question is still processing. Its saved conversation will show the result when it is available.</p>;
  } else {
    // FAILED | EXEC_FAILED | ERROR (and anything unexpected)
    body = (<>
      <DismissibleAlert resetKey={`${traceId}:${status}:${message || error}`} className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3" data-testid="error">
        <p className="font-semibold text-red-400 text-sm mb-1">
          {status === 'EXEC_FAILED' ? 'The query could not be executed' : status === 'FAILED' ? 'Could not generate a valid query' : 'Something went wrong'}
        </p>
        <p className="text-red-300/80 text-sm">{message || error || 'An error occurred.'}</p>
        {suggestRefresh && onRefreshSchema && <RefreshButton onRefresh={() => onRefreshSchema(response)} />}
      </DismissibleAlert>
      {details}
    </>);
  }

  return (
    <div className="space-y-4" data-testid="query-result" data-status={status}>
      {response.query && response.query.language !== 'sql' && <pre className="text-sm whitespace-pre-wrap" data-testid="native-query">
        {typeof response.query.value === 'string' ? response.query.value : JSON.stringify(response.query.value, null, 2)}
      </pre>}
      {body}
      {traceId && (
        <p className="text-[11px] text-muted font-mono break-all">trace {traceId}</p>
      )}
    </div>
  );
}
