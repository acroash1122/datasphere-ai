import { useEffect, useState } from 'react';
import { getRecommendations } from '../../services/recommendationService';
import Icon from '../shared/Icon';

export default function QuestionRecommendations({ connectionId, sessionKey, available, disabled, onChoose }) {
  const [revision, setRevision] = useState(0);
  const identity = `${sessionKey}:${connectionId}:${revision}`;
  const [state, setState] = useState({ identity: '', status: 'loading', items: [] });

  useEffect(() => {
    const changed = event => {
      if (!event.detail || event.detail.connectionId === connectionId) setRevision(n => n + 1);
    };
    // Focus rechecks server metadata after a schema refresh in another tab.
    const focus = () => setRevision(n => n + 1);
    window.addEventListener('datasphere:schema-changed', changed);
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('datasphere:schema-changed', changed);
      window.removeEventListener('focus', focus);
    };
  }, [connectionId]);

  useEffect(() => {
    if (!connectionId || !available) return;
    const controller = new AbortController();
    let active = true;
    setState({ identity, status: 'loading', items: [] });
    getRecommendations(connectionId, controller.signal).then(({ data }) => {
      if (!active) return;
      if (data.connection_id !== connectionId || !Array.isArray(data.recommendations)
          || data.recommendations.some(r => typeof r.question !== 'string' || !r.question.trim())) throw new Error('Invalid suggestions');
      setState({ identity, status: 'ready', items: data.recommendations });
    }).catch(err => {
      if (!active) return;
      const data = err?.response?.data;
      // Recognize the existing refusal as well, while older backend instances
      // are being restarted. Never render an arbitrary downstream error body.
      const systemDatabase = err?.response?.status === 400 && (
        data?.code === 'SYSTEM_DATABASE_NOT_ALLOWED'
        || data?.error === "This is DataSphere's own system database and cannot be used as a data source."
      );
      setState({ identity, status: systemDatabase ? 'blocked' : 'error', items: [] });
    });
    return () => { active = false; controller.abort(); };
  }, [identity, connectionId, available]);

  if (!connectionId) return null;
  const current = state.identity === identity ? state : { status: 'loading', items: [] };
  return (
    <section className="w-full mt-4 text-left" aria-label="Suggested questions">
      <p className="text-xs font-medium text-dark-200 mb-2">Try asking...</p>
      {!available ? <p className="text-xs text-muted" role="status">Suggestions need an available connection.</p>
        : current.status === 'loading' ? <p className="text-xs text-muted" role="status">Finding questions for this database...</p>
        : current.status === 'blocked' ? <p role="status" className="text-xs text-muted">
          This connection points to DataSphere's internal database and cannot be used for suggestions.
          {' '}Select a business database. An Administrator can update this connection on the Connections page.
        </p>
        : current.status === 'error' ? <div role="status" className="text-xs text-muted">
          <p>Could not load suggestions. You can still write your own question.</p>
          <button type="button" className="btn-secondary mt-2" onClick={() => setRevision(n => n + 1)}>Retry suggestions</button>
        </div>
        : current.items.length === 0 ? <p role="status" className="text-xs text-muted">No suggestions available for this schema. Write a question about your data.</p>
        : <><div className="chat-examples">
          {current.items.map(item => <button key={item.id} type="button" className="chat-example" disabled={disabled}
            onClick={() => onChoose(item.question)}><span>{item.question}</span><Icon name="arrow" size={14} /></button>)}
        </div><p className="text-[11px] text-muted mt-2">Based on the saved schema. Review and edit before asking; results depend on query validation.</p></>}
    </section>
  );
}
