import { useState, useEffect, useRef } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useAuth, PERMISSIONS } from '../context/AuthContext';
import { getConnections, refreshSchema } from '../services/connectionService';
import { ask, ASK_TIMEOUT_MS } from '../services/askService';
import { errorMessage } from '../services/api';
import QueryResultCard from '../components/query/QueryResultCard';
import PinInsightModal from '../components/shared/PinInsightModal';
import Toast, { useToast } from '../components/shared/Toast';

// ═══════════════════════════════════════════════════════════
// AI Chat — question → validated SQL → read-only execution → chart
// ═══════════════════════════════════════════════════════════
// POST /api/ask { question, connection_id } (95 s client timeout; the
// model runs locally and CPU answers are slow). Each response renders
// with QueryResultCard; Admins/Editors can pin the selected chart.

const EXAMPLES = [
  'monthly revenue in 2025',
  'revenue by region',
  'share of orders by category',
  'top 10 customers by total spend',
];

let nextId = 1;
const newId = () => nextId++;

// Turns a failed request into a card the UI can render. A 4xx/5xx that
// still carries a pipeline response (status + trace_id) is shown as-is.
function failureResponse(err, question) {
  const data = err?.response?.data;
  if (data && typeof data === 'object' && data.status) return { question, ...data };
  const timedOut = err?.code === 'ECONNABORTED';
  return {
    status: 'ERROR',
    question,
    message: timedOut
      ? `No answer after ${Math.round(ASK_TIMEOUT_MS / 1000)} s. The local model may still be loading — try again in a moment.`
      : errorMessage(err, 'Something went wrong.'),
  };
}

function ThinkingCard({ startedAt }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <div className="card max-w-4xl" data-testid="thinking">
      <div className="flex items-center gap-3">
        <div className="w-5 h-5 border-2 border-dark-600 border-t-primary-500 rounded-full animate-spin" />
        <div>
          <p className="text-sm text-dark-200">Running locally — CPU answers can take up to a minute</p>
          <p className="text-xs text-dark-500 mt-0.5">
            Linking schema → planning joins → generating SQL → validating → executing read-only · {seconds}s
          </p>
        </div>
      </div>
    </div>
  );
}

export default function ChatPage() {
  const { can } = useAuth();
  const canPin     = can(PERMISSIONS.INSIGHTS_PIN);
  const canRefresh = can(PERMISSIONS.SCHEMA_REFRESH);
  const canManage  = can(PERMISSIONS.CONNECTIONS_MANAGE);

  const [searchParams, setSearchParams] = useSearchParams();
  const [connectionId, setConnectionId] = useState(searchParams.get('connection') || '');
  const [connections, setConnections]   = useState([]);
  const [connError, setConnError]       = useState('');
  const [connLoaded, setConnLoaded]     = useState(false);
  const [question, setQuestion] = useState('');
  const [pending, setPending]   = useState(null);   // { startedAt } while a question runs
  const [messages, setMessages] = useState([]);
  const [pinRequest, setPinRequest] = useState(null);
  const [toast, showToast, closeToast] = useToast(6000);
  const bottomRef = useRef(null);

  useEffect(() => {
    getConnections()
      .then(({ data }) => {
        const list = data.connections || [];
        setConnections(list);
        // Pre-select the only connection, or drop a stale ?connection= id
        setConnectionId(current => {
          if (current && list.some(c => c.id === current)) return current;
          return list.length === 1 ? list[0].id : '';
        });
        setConnLoaded(true);
      })
      .catch(err => {
        setConnError(errorMessage(err, 'Failed to load connections.'));
        setConnLoaded(true);
      });
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages, pending]);

  const selectConnection = (id) => {
    setConnectionId(id);
    setSearchParams(id ? { connection: id } : {}, { replace: true });
  };

  const submit = async (text = question) => {
    const q = text.trim();
    if (!q || !connectionId || pending) return;
    const connId = connectionId;
    setMessages(prev => [...prev, { id: newId(), role: 'user', text: q }]);
    setQuestion('');
    setPending({ startedAt: Date.now() });

    let response;
    try {
      const { data } = await ask({ question: q, connection_id: connId });
      response = { question: q, ...data };
    } catch (err) {
      response = failureResponse(err, q);
    }
    setMessages(prev => [...prev, { id: newId(), role: 'ai', connectionId: connId, response }]);
    setPending(null);
  };

  // ChartView awaits this promise: resolve → "Pinned", reject → "Retry pin".
  const handlePin = (chartConfig, response) => new Promise((resolve, reject) => {
    setPinRequest({ chartConfig, response, resolve, reject });
  });

  const handleRefreshSchema = (connId) => async () => {
    try {
      const { data } = await refreshSchema(connId);
      showToast(data.changed ? 'Schema updated — ask your question again' : (data.message || 'No changes'),
        data.changed ? 'success' : 'info');
    } catch (err) {
      showToast(errorMessage(err, 'Schema refresh failed.'), 'error');
      throw err;
    }
  };

  const activeConnection = connections.find(c => c.id === connectionId);

  return (
    <div className="flex flex-col h-[calc(100vh-4rem)] animate-fade-in">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">AI Query Chat</h1>
          <p className="text-dark-400 text-sm mt-1">
            Ask questions in plain English — SQL is validated and run read-only
          </p>
        </div>
        <select value={connectionId} onChange={e => selectConnection(e.target.value)} aria-label="Connection"
                className="bg-dark-800 border border-dark-600 rounded-xl px-4 py-2.5 text-sm text-dark-200
                           focus:border-primary-500 transition-all min-w-[240px]">
          <option value="">Select a connection...</option>
          {connections.map(c => <option key={c.id} value={c.id}>{c.connection_name}</option>)}
        </select>
      </div>

      {connError && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3 mb-4" role="alert">
          {connError}
        </div>
      )}
      {activeConnection?.privilege_warning && (
        <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs rounded-xl px-4 py-2 mb-4">
          ⚠ This connection's user can modify data. Queries still run in a read-only transaction.
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-2 mb-4">
        {messages.length === 0 && !pending && (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="text-6xl mb-4">💬</div>
            {connLoaded && connections.length === 0 && !connError ? (
              <>
                <h3 className="text-lg font-semibold text-dark-300">No database connected yet</h3>
                <p className="text-dark-500 text-sm mt-2 max-w-md">
                  {canManage
                    ? <>Add one on the <Link to="/connections" className="text-primary-400 hover:text-primary-300">Connections</Link> page first.</>
                    : 'Ask your workspace Administrator to connect a database.'}
                </p>
              </>
            ) : (
              <>
                <h3 className="text-lg font-semibold text-dark-300">Start a conversation</h3>
                <p className="text-dark-500 text-sm mt-2 max-w-md">
                  {connectionId ? 'Try one of these:' : 'Select a database connection, then ask a question.'}
                </p>
                {connectionId && (
                  <div className="flex flex-wrap justify-center gap-2 mt-4 max-w-xl">
                    {EXAMPLES.map(ex => (
                      <button key={ex} type="button" onClick={() => submit(ex)}
                        className="text-xs px-3 py-1.5 rounded-full border border-dark-600 text-dark-300
                                   hover:border-primary-500/40 hover:text-primary-300 transition-all">
                        {ex}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {messages.map(msg => (
          <div key={msg.id} className={`animate-slide-up ${msg.role === 'user' ? 'flex justify-end' : ''}`}>
            {msg.role === 'user' ? (
              <div className="bg-primary-600/20 border border-primary-500/20 rounded-2xl rounded-tr-sm px-5 py-3 max-w-lg">
                <p className="text-dark-100 text-sm">{msg.text}</p>
              </div>
            ) : (
              <div className="card max-w-4xl">
                <QueryResultCard
                  response={msg.response}
                  onPin={canPin ? handlePin : undefined}
                  onRefreshSchema={canRefresh ? handleRefreshSchema(msg.connectionId) : undefined}
                />
              </div>
            )}
          </div>
        ))}

        {pending && <ThinkingCard startedAt={pending.startedAt} />}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <form className="glass rounded-2xl p-3 flex gap-3 items-center"
            onSubmit={e => { e.preventDefault(); submit(); }}>
        <input className="flex-1 bg-transparent text-dark-100 placeholder-dark-500 px-4 py-3 text-sm focus:outline-none"
          aria-label="Question"
          placeholder={connectionId ? 'Ask a question about your data...' : 'Select a connection first...'}
          value={question} onChange={e => setQuestion(e.target.value)} maxLength={1000}
          disabled={!connectionId || !!pending} />
        <button type="submit" disabled={!!pending || !connectionId || !question.trim()}
          className="btn-primary !px-5 !py-2.5 disabled:opacity-40 disabled:cursor-not-allowed">
          {pending ? '...' : 'Ask →'}
        </button>
      </form>

      {/* Pin dialog */}
      {pinRequest && (
        <PinInsightModal
          traceId={pinRequest.response.trace_id}
          chartConfig={pinRequest.chartConfig}
          defaultTitle={pinRequest.response.question || ''}
          onSaved={insight => {
            pinRequest.resolve(insight);
            setPinRequest(null);
            showToast(<>Saved to insights · <Link to={insight?.id ? `/insights/${insight.id}` : '/insights'}
              className="underline hover:text-green-200">open</Link></>);
          }}
          onCancel={() => {
            pinRequest.reject(new Error('cancelled'));
            setPinRequest(null);
          }}
        />
      )}

      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
