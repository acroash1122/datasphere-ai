import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';

export function NoticeCountdown({ duration, paused = false }) {
  return (
    <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-current/10">
      <div className="notice-countdown h-full bg-current opacity-60"
        style={{ '--notice-duration': `${duration}ms`, animationPlayState: paused ? 'paused' : 'running' }} />
    </div>
  );
}

// One timer per mounted notice; parent rerenders do not restart its countdown.
export default function Notice({ children, onClose, duration = 6000, className = '', role = 'status', ...props }) {
  const close = useRef(onClose);
  close.current = onClose;
  const remaining = useRef(duration);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  useEffect(() => { remaining.current = duration; }, [duration]);
  useEffect(() => {
    if (paused || duration == null) return;
    const started = performance.now();
    const timer = setTimeout(() => close.current(), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [duration, paused]);

  return (
    <div {...props} role={role} aria-atomic="true" className={`relative overflow-hidden ${className}`}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <div className="pr-8">{children}</div>
      <button type="button" aria-label="Dismiss notification" onClick={() => close.current()}
        className="absolute right-1 top-1 inline-flex items-center justify-center w-7 h-7 rounded-md opacity-70 hover:opacity-100 hover:bg-current/10">
        <Icon name="close" size={16} />
      </button>
      {duration != null && <NoticeCountdown duration={duration} paused={paused} />}
    </div>
  );
}
