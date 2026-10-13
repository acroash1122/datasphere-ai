import { useCallback, useEffect, useRef, useState } from 'react';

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

  const close = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);

  const show = useCallback((message, tone = 'success') => {
    clearTimeout(timer.current);
    setToast({ message, tone, id: Date.now() });
    timer.current = setTimeout(() => setToast(null), duration);
  }, [duration]);

  useEffect(() => () => clearTimeout(timer.current), []);

  return [toast, show, close];
}

export default function Toast({ toast, onClose }) {
  if (!toast) return null;
  return (
    <div className="fixed bottom-6 right-6 z-[60] animate-slide-up" role="status" data-testid="toast">
      <div className={`glass rounded-xl px-4 py-3 shadow-2xl flex items-center gap-3 border text-sm
                       ${TONE[toast.tone] || TONE.info}`}>
        <span>{toast.message}</span>
        <button type="button" onClick={onClose} aria-label="Dismiss"
          className="text-dark-500 hover:text-dark-200 leading-none">×</button>
      </div>
    </div>
  );
}
