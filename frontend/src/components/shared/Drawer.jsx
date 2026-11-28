import { useRef, useId } from 'react';
import useDialogFocus from './useDialogFocus';
import Icon from './Icon';

export default function Drawer({ open = true, title, subtitle, onClose, children, side = 'right', width = 'max-w-2xl' }) {
  const ref = useRef(null), titleId = useId();
  useDialogFocus(ref, open, onClose);
  if (!open) return null;
  return <div className={`fixed inset-0 z-50 flex ${side === 'left' ? 'justify-start' : 'justify-end'}`}>
    <div className="absolute inset-0 bg-dark-950/80" onClick={onClose} />
    <aside ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className={`relative w-full ${width} h-full bg-dark-900 border-x border-dark-700/50 shadow-2xl flex flex-col animate-fade-in min-w-0`}>
      <div className="flex items-start justify-between gap-4 px-4 sm:px-6 py-4 border-b border-dark-700/50">
        <div className="min-w-0"><h2 id={titleId} className="text-lg font-semibold text-dark-100">{title}</h2>
          {subtitle && <p className="text-xs text-muted font-mono mt-0.5 truncate">{subtitle}</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="icon-button"><Icon name="close" size={18} /></button>
      </div>
      <div className={`flex-1 min-h-0 overflow-y-auto ${side === 'left' ? 'p-0' : 'px-4 sm:px-6 py-5'}`}>{children}</div>
    </aside>
  </div>;
}
