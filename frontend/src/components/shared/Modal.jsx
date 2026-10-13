import { useEffect } from 'react';

// ═══════════════════════════════════════════════════════════
// Modal — centred dialog with a dimmed backdrop
// ═══════════════════════════════════════════════════════════
// Esc and a backdrop click call onClose (unless `busy`).

export default function Modal({ open = true, title, onClose, busy = false, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = e => { if (e.key === 'Escape' && !busy) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-dark-950/70 backdrop-blur-sm"
           onClick={() => { if (!busy) onClose?.(); }} />
      <div role="dialog" aria-modal="true" aria-label={title}
           className={`relative w-full ${width} glass rounded-2xl shadow-2xl animate-fade-in
                       max-h-[90vh] flex flex-col`}>
        <div className="flex items-center justify-between px-6 py-4 border-b border-dark-700/50">
          <h2 className="text-lg font-semibold text-dark-100">{title}</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close"
            className="text-dark-500 hover:text-dark-200 disabled:opacity-40 text-xl leading-none">×</button>
        </div>
        <div className="px-6 py-5 overflow-y-auto">{children}</div>
        {footer && <div className="px-6 py-4 border-t border-dark-700/50 flex justify-end gap-3">{footer}</div>}
      </div>
    </div>
  );
}
