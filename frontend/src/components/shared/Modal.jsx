import { useRef, useId } from 'react';
import useDialogFocus from './useDialogFocus';
import Icon from './Icon';

export default function Modal({ open = true, title, onClose, busy = false, children, footer, width = 'max-w-lg' }) {
  const ref = useRef(null), titleId = useId();
  useDialogFocus(ref, open, onClose, busy);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
    <div className="absolute inset-0 bg-dark-950/80" onClick={() => { if (!busy) onClose?.(); }} />
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}
      className={`relative w-full ${width} dialog-surface shadow-2xl animate-fade-in max-h-[90dvh] flex flex-col min-w-0`}>
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-dark-700/50">
        <h2 id={titleId} className="text-lg font-semibold text-dark-100 break-words min-w-0">{title}</h2>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="icon-button disabled:opacity-40"><Icon name="close" size={18} /></button>
      </div>
      <div className="px-4 sm:px-6 py-5 overflow-y-auto min-h-0">{children}</div>
      {footer && <div className="px-4 sm:px-6 py-4 border-t border-dark-700/50 flex flex-wrap justify-end gap-3">{footer}</div>}
    </div>
  </div>;
}
