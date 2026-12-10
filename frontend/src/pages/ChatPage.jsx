import { useState, useEffect, useRef } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useAuth, PERMISSIONS } from '../context/AuthContext';
import { getConnections, refreshSchema } from '../services/connectionService';
import { ask, ASK_TIMEOUT_MS } from '../services/askService';
import { errorMessage } from '../services/api';
import QueryResultCard from '../components/query/QueryResultCard';
import PinInsightModal from '../components/shared/PinInsightModal';
import Toast, { useToast } from '../components/shared/Toast';
import DismissibleAlert from '../components/shared/DismissibleAlert';
import ConversationList from '../components/query/ConversationList';
import { getConversations, createConversation, getConversation, renameConversation, deleteConversation, saveTurnChart } from '../services/conversationService';
import { turnMessages } from '../lib/conversationResponse';
import { recommendChart } from '../lib/recommendChart';
import { getModelStatus } from '../services/modelService';
import Icon from '../components/shared/Icon';
import QuestionRecommendations from '../components/query/QuestionRecommendations';

// ═══════════════════════════════════════════════════════════
// AI Chat — question → validated SQL → read-only execution → chart
// ═══════════════════════════════════════════════════════════
// POST /api/ask { question, connection_id } (220 s client timeout: up to
// 180 s of local model + 30 s of execution on the server; CPU answers are slow). Each response renders
// with QueryResultCard; Admins/Editors can pin the selected chart.

let nextId = 1;
const newId = () => nextId++;

// Turns a failed request into a card the UI can render. A 4xx/5xx that
// still carries a pipeline response (status + trace_id) is shown as-is;
// errors are { error } (API_CONTRACT §3), so `message` falls back to it.
function failureResponse(err, question) {
  const data = err?.response?.data;
  if (data && typeof data === 'object' && data.status) {
    return { question, ...data, message: data.message || data.error || errorMessage(err, 'Something went wrong.') };
  }
  const timedOut = err?.code === 'ECONNABORTED';
  return {
    status: 'ERROR',
    question,
    message: timedOut
      ? `No answer after ${Math.round(ASK_TIMEOUT_MS / 1000)} s. Check the saved conversation before submitting again; the request may still be processing.`
      : errorMessage(err, 'Something went wrong.'),
  };
}

const THINKING_MESSAGES = [
  'Preparing your answer',
  "Let's see what your data has to say...",
  'Looking for the story behind the numbers...',
  'A good question deserves a closer look...',
  'Turning curiosity into insight...',
  'Still on it. Thanks for hanging in there!',
];

function ThinkingCard({ startedAt }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const message = THINKING_MESSAGES[Math.floor(seconds / 8) % THINKING_MESSAGES.length];
  return (
    <div className="answer-surface" data-testid="thinking" role="status" aria-live="polite">
      <div className="flex items-center gap-3">
        <div className="w-5 h-5 border-2 border-dark-600 border-t-primary-500 rounded-full animate-spin" />
        <div>
          <p className="text-sm font-medium text-dark-200">{message}</p>
          <p className="text-xs text-muted mt-0.5">
            Your question is processing. Results will appear when it completes. <span aria-live="off">{seconds}s elapsed.</span>
          </p>
        </div>
      </div>
    </div>
  );
}

export default function ChatPage() {
  const { can, user } = useAuth();
  const canPin     = can(PERMISSIONS.INSIGHTS_PIN);
  const canRefresh = can(PERMISSIONS.SCHEMA_REFRESH);
  const canManage  = can(PERMISSIONS.CONNECTIONS_MANAGE);

  const [searchParams, setSearchParams] = useSearchParams();
  const conversationId = searchParams.get('conversation');
  const urlConnectionId = searchParams.get('connection') || '';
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
  const questionRef = useRef(null);
  const [conversations, setConversations] = useState([]);
  const [conversationTotal, setConversationTotal] = useState(0);
  const [listPage, setListPage] = useState(1);
  const [conversation, setConversation] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [turnTotal, setTurnTotal] = useState(0);
  const [connectionAvailable, setConnectionAvailable] = useState(true);
  const [modelStatus, setModelStatus] = useState({ state: 'checking', model_loaded: false, message: 'Checking AI model readiness...' });
  const activeId = useRef(conversationId);
  const createdHere = useRef(null);
  const pageCount = useRef(1);
  const alive = useRef(true);
  const generation = useRef(0);
  const historyRead = useRef(0);
  const sessionKey = `${user?.id}:${user?.workspace_id}`;
  const sessionRef = useRef(sessionKey);
  sessionRef.current = sessionKey;

  useEffect(() => {
    let active = true;
    let checking = false;
    setModelStatus({ state: 'checking', model_loaded: false, message: 'Checking AI model readiness...' });
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const { data } = await getModelStatus();
        if (active) setModelStatus(data);
      } catch {
        if (active) setModelStatus({ state: 'unavailable', model_loaded: false,
          message: 'Could not check AI readiness. Check that the backend and AI service are running.' });
      } finally { checking = false; }
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [sessionKey]);
  const modelReady = modelStatus.state === 'ready' && modelStatus.model_loaded === true;

  const refreshList = async (page = 1) => {
    const session = sessionRef.current;
    const { data } = await getConversations(page);
    if (!alive.current || sessionRef.current !== session) return;
    setConversations(prev => page === 1 ? data.conversations : [...prev, ...data.conversations]);
    setConversationTotal(data.total);
    setListPage(page);
  };

  const loadHistory = async (id, pages = 1) => {
    const session = sessionRef.current;
    const read = ++historyRead.current;
    const responses = await Promise.all(Array.from({ length: pages }, (_, i) => getConversation(id, i + 1)));
    if (!alive.current || activeId.current !== id || sessionRef.current !== session || read !== historyRead.current) return;
    const data = responses[0].data;
    const turns = responses.flatMap(r => r.data.turns);
    setConversation(data.conversation);
    setConnectionId(data.conversation.connection_id);
    setConnectionAvailable(data.connection_available);
    setMessages(turnMessages(turns, data.conversation.connection_id));
    setPending(data.pending ? { startedAt: new Date(data.pending.created_at).getTime() } : null);
    setTurnTotal(data.total);
    pageCount.current = pages;
    setHistoryError('');
  };

  useEffect(() => {
    alive.current = true;
    setConversations([]);
    refreshList().catch(err => { if (alive.current) setHistoryError(errorMessage(err, 'Could not load conversation history.')); });
    return () => { alive.current = false; generation.current++; };
  }, [sessionKey]);

  useEffect(() => {
    activeId.current = conversationId;
    if (createdHere.current === conversationId && conversationId) { createdHere.current = null; return; }
    generation.current++;
    pageCount.current = 1;
    setMessages([]); setPending(null); setPinRequest(null); setQuestion('');
    setConversation(null); setTurnTotal(0); setConnectionAvailable(true); setHistoryError('');
    if (!conversationId) { setHistoryLoading(false); return; }
    setHistoryLoading(true);
    loadHistory(conversationId).catch(err => {
      if (alive.current && activeId.current === conversationId) setHistoryError(errorMessage(err, 'Could not open conversation.'));
    }).finally(() => { if (alive.current && activeId.current === conversationId) setHistoryLoading(false); });
  }, [conversationId, sessionKey]);

  // Refreshing/navigating during inference resumes observation, never execution.
  useEffect(() => {
    if (!conversationId || !pending) return;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try { await loadHistory(conversationId, pageCount.current); }
      catch (err) { if (alive.current && activeId.current === conversationId) setHistoryError(errorMessage(err, 'Could not refresh history.')); }
      finally { polling = false; }
    }, 3000);
    return () => clearInterval(timer);
  }, [conversationId, !!pending]);

  useEffect(() => {
    const session = sessionKey;
    setConnections([]); setConnError(''); setConnLoaded(false);
    getConnections()
      .then(({ data }) => {
        if (!alive.current || sessionRef.current !== session) return;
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
        if (!alive.current || sessionRef.current !== session) return;
        setConnError(errorMessage(err, 'Failed to load connections.'));
        setConnLoaded(true);
      });
  }, [sessionKey]);

  // Query-string navigation can reuse this page instance. Saved conversations
  // retain their stored connection; standalone chat follows the current URL.
  useEffect(() => {
    if (conversationId) return;
    const selected = !connLoaded ? urlConnectionId : connections.some(c => c.id === urlConnectionId)
      ? urlConnectionId : connections.length === 1 ? connections[0].id : '';
    if (connectionId === selected) return;
    activeId.current = null;
    generation.current++;
    historyRead.current++;
    setMessages([]); setPending(null); setConversation(null); setQuestion(''); setPinRequest(null);
    setHistoryError(''); setConnectionAvailable(true); setHistoryLoading(false); setTurnTotal(0);
    setConnectionId(selected);
    // The picker already updates local state and URL together. Only navigation
    // or a newly loaded connection list should reconcile them here.
  }, [urlConnectionId, conversationId, connLoaded, connections]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages, pending]);

  const selectConnection = (id) => {
    activeId.current = null;
    generation.current++;
    setConnectionId(id);
    setSearchParams(id ? { connection: id } : {}, { replace: true });
  };

  const newChat = () => {
    activeId.current = null;
    generation.current++;
    setMessages([]); setPending(null); setConversation(null); setQuestion(''); setHistoryError('');
    setConnectionAvailable(true); setHistoryLoading(false); setTurnTotal(0);
    setSearchParams(connectionId ? { connection: connectionId } : {});
  };

  const submit = async (text = question) => {
    const q = text.trim();
    if (!q || !connectionId || pending || historyLoading || !connectionAvailable || !modelReady || (conversationId && !conversation)) return;
    const connId = connectionId;
    const view = generation.current;
    const session = sessionRef.current;
    setMessages(prev => [...prev, { id: newId(), role: 'user', text: q }]);
    setQuestion('');
    setPending({ startedAt: Date.now() });

    let response;
    let id = conversationId;
    try {
      if (!id) {
        const created = await createConversation(connId);
        if (!alive.current || generation.current !== view || sessionRef.current !== session) return;
        id = created.data.conversation.id;
        activeId.current = id;
        createdHere.current = id;
        setConversation(created.data.conversation);
        setSearchParams({ conversation: id }, { replace: true });
      }
      const { data } = await ask({ question: q, connection_id: connId,
        conversation_id: id, client_request_id: crypto.randomUUID() });
      response = { question: q, ...data };
    } catch (err) {
      response = failureResponse(err, q);
      if (err.response?.data?.history_saved === false) {
        response.message = `${response.message || ''} ${err.response.data.error}`;
      }
    }
    if (!alive.current || generation.current !== view || sessionRef.current !== session || activeId.current !== id) return;
    historyRead.current++;
    if (response.history_saved === false) setHistoryError(response.error || 'This answer was not saved.');
    const chartConfig = response.status === 'EXECUTED' && response.result?.columns
      ? recommendChart(response.result.columns, response.result.rows, q) : null;
    if (response.turn_id && chartConfig && chartConfig.type !== 'empty') {
      saveTurnChart(id, response.turn_id, chartConfig).catch(() => {
        if (alive.current && activeId.current === id) setHistoryError('The answer was saved, but its chart choice could not be saved.');
      });
    }
    if (response.status !== 'PENDING') setMessages(prev => [...prev, {
      id: response.turn_id || newId(), turnId: response.turn_id, role: 'ai', connectionId: connId, response, chartConfig,
    }]);
    else { await loadHistory(id); return; }
    setPending(null);
    refreshList().catch(() => {});
  };

  const updateChart = async (turnId, chartConfig) => {
    const id = activeId.current;
    if (!id || !turnId) return;
    try { await saveTurnChart(id, turnId, chartConfig); }
    catch (err) { showToast(errorMessage(err, 'Could not save chart choice.'), 'error'); }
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
    <div className="chat-layout animate-fade-in">
      <ConversationList conversations={conversations} activeId={conversationId} busy={!!pending}
        onNew={newChat} onOpen={id => { activeId.current = id; generation.current++; setSearchParams({ conversation: id }); }}
        onRename={async (id, title) => {
          try { await renameConversation(id, title); await refreshList(); }
          catch (err) { showToast(errorMessage(err), 'error'); throw err; }
        }}
        onDelete={async id => {
          try { await deleteConversation(id); if (activeId.current === id) newChat(); await refreshList(); }
          catch (err) { showToast(errorMessage(err), 'error'); throw err; }
        }}
        onMore={conversations.length < conversationTotal ? () => refreshList(listPage + 1).catch(err => setHistoryError(errorMessage(err))) : undefined} />
      <div className="chat-workbench">
      {/* Question workspace: the connection remains bound by the existing handler. */}
      <div className="chat-page-header">
        <div className="min-w-0">
          <h1>AI Query Chat</h1>
          <p className="text-muted text-xs mt-1" title={conversation?.title}>
            {conversation ? conversation.title : 'Ask a question. Explore the answer.'}
          </p>
        </div>
        <Link to="/insights" className="btn-secondary"><Icon name="bookmark" size={16} /> Dashboard</Link>
      </div>
      <div className="chat-connection-strip">
        <div className="chat-connection-picker">
          <Icon name="database" size={17} className="text-primary-300" />
          <label htmlFor="chat-connection" className="text-xs text-muted">Database</label>
          <select id="chat-connection" value={connectionId} onChange={e => selectConnection(e.target.value)} aria-label="Connection" disabled={!!pending}>
            <option value="">Select a connection...</option>
            {connections.map(c => <option key={c.id} value={c.id}>{c.connection_name}</option>)}
          </select>
        </div>
        {activeConnection?.database_name && <span className="text-[11px] text-muted font-mono truncate max-w-[200px]" title={activeConnection.database_name}>{activeConnection.database_name}</span>}
      </div>

      {historyLoading && <p role="status" className="text-sm text-dark-400">Loading conversation...</p>}
      <p role="status" data-testid="model-readiness" className={`chat-status ${modelReady ? 'text-primary-300' : 'text-amber-300'}`}>
        <span className="chat-status-dot" aria-hidden="true" />{modelReady ? 'AI model ready' : modelStatus.message}
      </p>
      {historyError && <p role="alert" className="text-sm text-red-400 mb-2">{historyError}</p>}
      {!connectionAvailable && <p className="text-sm text-amber-300 mb-2">The original connection is unavailable. Saved results remain readable.</p>}

      {connError && (
        <DismissibleAlert resetKey={connError} className="bg-red-500/10 border border-red-500/30 text-red-400 text-sm rounded-xl px-4 py-3 mb-4">
          {connError}
        </DismissibleAlert>
      )}
      {(activeConnection?.db_type === 'mongodb' || activeConnection?.privilege_warning) && (
        <DismissibleAlert resetKey={`${activeConnection.id}:${activeConnection.db_type}:${activeConnection.privilege_warning}`}
          className="bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs rounded-xl px-4 py-2 mb-4">
          <Icon name="warning" size={14} className="inline mr-1" />
          {activeConnection?.db_type === 'mongodb'
            ? 'MongoDB account permissions are unverified. Use a read-only account.'
            : "This connection's user can modify data. Queries still run in a read-only transaction."}
        </DismissibleAlert>
      )}

      {/* Messages */}
      <div className="chat-messages" aria-label="Conversation messages" role="region" tabIndex={0}>
        {messages.length === 0 && !pending && (
          <div className="chat-empty">
            <div className="empty-icon"><Icon name="sparkle" size={26} /></div>
            {connLoaded && connections.length === 0 && !connError ? (
              <>
                <h3 className="text-lg font-semibold text-dark-300">No database connected yet</h3>
                <p className="text-muted text-sm mt-2 max-w-md">
                  {canManage
                    ? <>Add one on the <Link to="/connections" className="text-primary-400 hover:text-primary-300">Connections</Link> page first.</>
                    : 'Ask your workspace Administrator to connect a database.'}
                </p>
              </>
            ) : (
              <>
                <h3>What would you like to understand?</h3>
                <p className="text-muted text-sm mt-2 max-w-md">
                  {connectionId ? 'Start with a business question, then explore the chart or table.' : 'Select a database connection above, then ask a question in your own words.'}
                </p>
                {connectionId && <QuestionRecommendations connectionId={connectionId}
                  sessionKey={`${sessionKey}:${user?.role}`} available={connectionAvailable && !!activeConnection && activeConnection.status !== 'ERROR'}
                  disabled={!modelReady || historyLoading || !!pending || (conversationId && !conversation)}
                  onChoose={text => { setQuestion(text); questionRef.current?.focus(); }} />}
              </>
            )}
          </div>
        )}

        {messages.map(msg => (
          <div key={msg.id} className="animate-slide-up">
            {msg.role === 'user' ? (
              <div className="question-message">
                <span className="question-mark"><Icon name="chat" size={16} /></span>
                <div><p className="eyebrow mb-1">Your question</p><p className="text-dark-100 text-sm font-medium [overflow-wrap:anywhere]">{msg.text}</p></div>
              </div>
            ) : (
              <div className="answer-surface">
                <QueryResultCard
                  response={msg.response}
                  initialChart={msg.chartConfig}
                  onChartChange={chart => updateChart(msg.turnId, chart)}
                  onPin={canPin && (msg.response.can_pin ?? (activeConnection?.db_type !== 'mongodb' || msg.response.query?.language === 'mongodb')) ? handlePin : undefined}
                  onRefreshSchema={canRefresh ? handleRefreshSchema(msg.connectionId) : undefined}
                />
              </div>
            )}
          </div>
        ))}

        {messages.filter(m => m.role === 'user').length < turnTotal && <button className="btn-secondary"
          onClick={() => loadHistory(conversationId, pageCount.current + 1).catch(err => setHistoryError(errorMessage(err)))}>More messages</button>}
        {pending && <ThinkingCard startedAt={pending.startedAt} />}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <form className="chat-composer"
            onSubmit={e => { e.preventDefault(); submit(); }}>
        <label htmlFor="business-question">Question</label>
        <div className="chat-composer-row">
        <input ref={questionRef} id="business-question" className="flex-1 bg-transparent text-dark-100 placeholder:text-muted px-2 sm:px-3 py-3 text-sm rounded-lg"
          aria-label="Question" aria-describedby="question-guidance"
          placeholder={connectionId ? 'Ask a question about your data...' : 'Select a connection first...'}
          value={question} onChange={e => setQuestion(e.target.value)} maxLength={1000}
          disabled={!connectionId || !!pending || historyLoading || !connectionAvailable || !modelReady || (conversationId && !conversation)} />
        <button type="submit" disabled={!!pending || !connectionId || !question.trim() || historyLoading || !connectionAvailable || !modelReady || (conversationId && !conversation)}
          className="btn-primary !px-5 !py-2.5 disabled:opacity-40 disabled:cursor-not-allowed">
          {pending ? '...' : <>Ask <Icon name="arrow" size={16} /></>}
        </button>
        </div>
        <p id="question-guidance" className="composer-guidance">
          {pending ? 'Your question is processing. Previous answers remain available above.'
            : !connectionId ? 'Choose a database above to enable questions.'
            : historyLoading ? 'Your conversation is loading. You can ask when it is ready.'
            : !connectionAvailable ? 'The original database is unavailable. Saved answers remain readable.'
            : !modelReady ? modelStatus.message
            : conversationId && !conversation ? 'Wait for the conversation to load before asking.'
            : 'Press Enter to ask. Queries run read-only; SQL and validation are available with each answer.'}
        </p>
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
    </div>
  );
}
