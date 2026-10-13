import { useEffect } from 'react';

// ═══════════════════════════════════════════════════════════
// Drawer — right-hand slide-over panel (audit trace journey)
// ═══════════════════════════════════════════════════════════

export default function Drawer({ open = true, title, subtitle, onClose, children }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = e => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-dark-950/60 backdrop-blur-sm" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label={title}
             className="relative w-full max-w-2xl h-full bg-dark-900 border-l border-dark-700/50
                        shadow-2xl flex flex-col animate-fade-in">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-dark-700/50">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-dark-100">{title}</h2>
            {subtitle && <p className="text-xs text-dark-500 font-mono mt-0.5 truncate">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="text-dark-500 hover:text-dark-200 text-2xl leading-none">×</button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </aside>
    </div>
  );
}
