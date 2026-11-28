import { useState, useId } from 'react';
import Icon from '../shared/Icon';

export default function ConversationList({ conversations, activeId, onOpen, onNew, onRename, onDelete, onMore, busy }) {
  const [expanded, setExpanded] = useState(false);
  const historyId = useId();
  const [editing, setEditing] = useState(null);
  const [title, setTitle] = useState('');
  const [deleting, setDeleting] = useState(null);
  const [working, setWorking] = useState(false);
  const perform = async fn => {
    setWorking(true);
    try { await fn(); setEditing(null); setDeleting(null); } finally { setWorking(false); }
  };
  return (
    <aside className="history-rail"
      aria-label="Conversation history">
      <div className="history-toolbar"><button className="btn-secondary" onClick={onNew} disabled={working}><Icon name="plus" size={17} />New chat</button>
        <button type="button" className="history-toggle" aria-expanded={expanded} aria-controls={historyId} onClick={() => setExpanded(value => !value)}>
          <Icon name="clock" size={15} />History <span className="text-muted tabular-nums">{conversations.length}</span>
        </button>
      </div>
      <p className="history-caption eyebrow">Your conversations</p>
      <div id={historyId} className={`history-items ${expanded ? 'is-open' : ''}`}>
      {conversations.length === 0 && <p className="text-xs text-muted px-2 py-4">Your saved conversations will appear here.</p>}
      {conversations.map(c => (
        <div key={c.id} className={`history-item ${c.id === activeId ? 'history-item-active' : ''}`}>
          {editing === c.id ? (
            <form onSubmit={e => { e.preventDefault(); perform(() => onRename(c.id, title)).catch(() => {}); }}>
              <input aria-label="Conversation title" className="input-field w-full" value={title}
                onChange={e => setTitle(e.target.value)} maxLength={255} autoFocus />
              <button disabled={working || !title.trim()} className="text-xs text-primary-300 mr-2">Save title</button>
              <button type="button" className="text-xs" onClick={() => setEditing(null)}>Cancel rename</button>
            </form>
          ) : (
            <>
              <button className="text-left text-sm text-dark-200 w-full truncate" aria-current={c.id === activeId ? 'page' : undefined}
                onClick={() => onOpen(c.id)} title={c.title}>{c.title}</button>
              <p className="text-[10px] text-muted">{c.database_type}</p>
              <div className="flex gap-3 text-xs text-dark-400 mt-1">
                <button disabled={working} aria-label={`Rename ${c.title}`} onClick={() => { setEditing(c.id); setTitle(c.title); }}>Rename</button>
                <button disabled={working || (busy && c.id === activeId)} aria-label={`Delete ${c.title}`} onClick={() => setDeleting(c.id)}>Delete</button>
              </div>
              {deleting === c.id && <div className="text-xs text-dark-300 mt-2">
                <p>Delete this conversation and its saved results?</p>
                <button className="text-red-400 mr-3" disabled={working}
                  onClick={() => perform(() => onDelete(c.id)).catch(() => {})}>Confirm delete</button>
                <button disabled={working} onClick={() => setDeleting(null)}>Cancel delete</button>
              </div>}
            </>
          )}
        </div>
      ))}
      {onMore && <button className="text-sm text-primary-300" onClick={onMore}>More conversations</button>}
      </div>
    </aside>
  );
}
