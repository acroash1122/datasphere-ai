import { useCallback, useEffect, useRef, useState } from 'react';
import { NoticeCountdown } from './Notice';

// ═══════════════════════════════════════════════════════════
// Toast — transient bottom-right notification
// ═══════════════════════════════════════════════════════════
// const [toast, showToast, closeToast] = useToast();
// showToast('Schema updated', 'success');  …  <Toast toast={toast} onClose={closeToast} />

const TONE = {
  success: 'border-green-500/30 text-green-300',
  info:    'border-primary-500/30 text-primary-300',
  warning: 'border-amber-500/30 text-amber-300',
  error:   'border-red-500/30 text-red-300',
};

export function useToast(duration = 4000) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const nextId = useRef(0);

  const close = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);

  const show = useCallback((message, tone = 'success') => {
    clearTimeout(timer.current);
    setToast({ message, tone, id: ++nextId.current, duration });
    timer.current = setTimeout(() => setToast(null), duration);
  }, [duration]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return [toast, show, close];
}

export default function Toast({ toast, onClose }) {
  if (!toast) return null;
  return (
    <div key={toast.id} className="toast-position animate-slide-up" role="status" aria-atomic="true" data-testid="toast">
      <div className={`glass relative overflow-hidden rounded-xl px-4 py-3 shadow-2xl flex items-center gap-3 border text-sm
                       ${TONE[toast.tone] || TONE.info}`}>
        <span className="min-w-0 break-words">{toast.message}</span>
        <button type="button" onClick={onClose} aria-label="Dismiss"
          className="text-muted hover:text-dark-200 leading-none">×</button>
        <NoticeCountdown duration={toast.duration || 4000} />
      </div>
    </div>
  );
}
