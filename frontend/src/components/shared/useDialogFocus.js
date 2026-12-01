import { useLayoutEffect, useRef } from 'react';

const stack = [];
let previousOverflow = '';
const selector = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const focusable = root => [...root.querySelectorAll(selector)].filter(el =>
  !el.closest('[hidden],[inert]') && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden');

// Modal keyboard/focus behavior only. Application state and requests stay with callers.
export default function useDialogFocus(ref, open, onClose, busy = false) {
  const options = useRef({ onClose, busy });
  options.current = { onClose, busy };
  const trigger = useRef(typeof document !== 'undefined' ? document.activeElement : null);
  useLayoutEffect(() => {
    if (!open || !ref.current) return undefined;
    const root = ref.current;
    const restore = root.contains(document.activeElement) ? trigger.current : document.activeElement;
    if (!stack.length) { previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    stack.push(root);
    const top = () => stack[stack.length - 1] === root;
    const first = root.querySelector('[data-dialog-initial-focus]')
      || root.querySelector('[autofocus]') || focusable(root)[0] || root;
    if (!root.contains(document.activeElement)) first.focus();
    const onKey = event => {
      if (!top()) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (!options.current.busy) options.current.onClose?.();
      }
      if (event.key !== 'Tab') return;
      const items = focusable(root), firstItem = items[0], lastItem = items[items.length - 1];
      if (!items.length) { event.preventDefault(); root.focus(); return; }
      if (event.shiftKey && (document.activeElement === firstItem || document.activeElement === root)) {
        event.preventDefault(); lastItem.focus();
      } else if (!event.shiftKey && (document.activeElement === lastItem || !root.contains(document.activeElement))) {
        event.preventDefault(); firstItem.focus();
      }
    };
    const keepInside = event => { if (top() && !root.contains(event.target)) (focusable(root)[0] || root).focus(); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', keepInside);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', keepInside);
      const index = stack.indexOf(root); if (index !== -1) stack.splice(index, 1);
      if (!stack.length) document.body.style.overflow = previousOverflow;
      if (restore?.isConnected) restore.focus();
    };
  }, [open, ref]);
}
