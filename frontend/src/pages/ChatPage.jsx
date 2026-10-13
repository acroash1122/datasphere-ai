import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getConnections } from '../services/connectionService';
import { runQuery } from '../services/queryService';

export default function ChatPage() {
  const [searchParams] = useSearchParams();
  const [connectionId, setConnectionId] = useState(searchParams.get('connection') || '');
  const [connections, setConnections] = useState([]);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);

  useEffect(() => {
    getConnections().then(({ data }) => setConnections(data.connections)).catch(console.error);
  }, []);

  const handleSubmit = async () => {
    if (!prompt.trim() || !connectionId) return;
    const userMsg = { role: 'user', text: prompt };
    setMessages(prev => [...prev, userMsg]);
    setLoading(true);
    setPrompt('');

    try {
      const { data } = await runQuery({ user_prompt: prompt, connection_id: connectionId });
      setMessages(prev => [...prev, { role: 'ai', ...data }]);
    } catch (err) {
      setMessages(prev => [...prev, { role: 'ai', status: 'ERROR', message: err.response?.data?.error || 'Something went wrong' }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-2rem)] animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-2xl font-bold text-dark-100">AI Query Chat</h1>
          <p className="text-dark-400 text-sm mt-1">Ask questions about your data in plain English</p>
        </div>
        <select value={connectionId} onChange={e => setConnectionId(e.target.value)}
                className="bg-dark-800 border border-dark-600 rounded-xl px-4 py-2.5 text-sm text-dark-200 focus:border-primary-500 transition-all min-w-[220px]">
          <option value="">Select a connection...</option>
          {connections.map(c => <option key={c.id} value={c.id}>{c.connection_name}</option>)}
        </select>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-2 mb-4">
        {messages.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="text-6xl mb-4">💬</div>
            <h3 className="text-lg font-semibold text-dark-300">Start a conversation</h3>
            <p className="text-dark-500 text-sm mt-2 max-w-md">Select a database connection and ask a question like "Show me the top 10 customers by total orders"</p>
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`animate-slide-up ${msg.role === 'user' ? 'flex justify-end' : ''}`}>
            {msg.role === 'user' ? (
              <div className="bg-primary-600/20 border border-primary-500/20 rounded-2xl rounded-tr-sm px-5 py-3 max-w-lg">
                <p className="text-dark-100 text-sm">{msg.text}</p>
              </div>
            ) : (
              <div className="card max-w-3xl space-y-4">
                {/* ERROR */}
                {msg.status === 'ERROR' && (
                  <div className="bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3">
                    <p className="text-red-400 text-sm">{msg.message || 'An error occurred.'}</p>
                  </div>
                )}

                {/* CLARIFY */}
                {msg.status === 'CLARIFY' && (
                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3">
                    <p className="font-semibold text-amber-400 text-sm mb-1">🤔 Need clarification</p>
                    <p className="text-amber-300/80 text-sm">{msg.clarify_message}</p>
                  </div>
                )}

                {/* APPROVED — SQL + reasoning */}
                {msg.status === 'APPROVED' && (<>
                  {/* Reasoning trace */}
                  {msg.reasoning_trace?.length > 0 && (
                    <div className="bg-dark-900/60 rounded-xl px-4 py-3 border border-dark-700/50">
                      <h4 className="text-xs font-semibold text-dark-400 uppercase tracking-wider mb-2">AI Reasoning Trace</h4>
                      <ol className="space-y-1.5">
                        {msg.reasoning_trace.map((step, j) => (
                          <li key={j} className="text-sm text-dark-300 flex gap-2">
                            <span className="text-primary-400 font-mono text-xs mt-0.5">{j+1}.</span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {/* SQL */}
                  <div className="bg-dark-950 rounded-xl p-4 border border-dark-700/50">
                    <p className="text-xs text-primary-400 font-mono mb-2 flex items-center gap-2">
                      <span className="w-2 h-2 bg-green-400 rounded-full animate-pulse" />
                      READ-ONLY SQL — Display Only (Phase 1)
                    </p>
                    <pre className="text-blue-300 font-mono text-sm whitespace-pre-wrap leading-relaxed">{msg.sql_query}</pre>
                  </div>

                  {/* Confidence */}
                  {msg.intent && (
                    <div className="flex items-center gap-4 text-xs">
                      <span className="text-dark-500">Confidence:
                        <span className="ml-1 font-semibold text-green-400">{Math.round((msg.intent.confidence || 0) * 100)}%</span>
                      </span>
                      <span className="text-dark-500">Intent: <span className="ml-1 text-primary-400">{msg.intent.intent}</span></span>
                      <span className="text-dark-500">Table: <span className="ml-1 text-dark-300 font-mono">{msg.intent.target_table}</span></span>
                    </div>
                  )}
                </>)}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="card max-w-3xl animate-pulse">
            <div className="flex items-center gap-3">
              <div className="w-5 h-5 border-2 border-dark-600 border-t-primary-500 rounded-full animate-spin" />
              <span className="text-sm text-dark-400">AI is thinking...</span>
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <div className="glass rounded-2xl p-3 flex gap-3 items-center">
        <input className="flex-1 bg-transparent text-dark-100 placeholder-dark-500 px-4 py-3 text-sm focus:outline-none"
          placeholder={connectionId ? 'Ask a question about your data...' : 'Select a connection first...'}
          value={prompt} onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleSubmit()}
          disabled={!connectionId || loading} />
        <button onClick={handleSubmit} disabled={loading || !connectionId || !prompt.trim()}
          className="btn-primary !px-5 !py-2.5 disabled:opacity-40 disabled:cursor-not-allowed">
          {loading ? '...' : 'Ask →'}
        </button>
      </div>
    </div>
  );
}
