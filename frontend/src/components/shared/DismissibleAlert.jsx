import { useState } from 'react';
import Notice from './Notice';

function AlertMessage({ onClose, ...props }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return <Notice {...props} duration={null} onClose={() => {
    setDismissed(true);
    onClose?.();
  }} />;
}

// Important messages stay visible until dismissed. A new message/context gets
// a fresh close state, without changing its underlying error or safety checks.
export default function DismissibleAlert({ resetKey, role = 'alert', ...props }) {
  return <AlertMessage key={resetKey} role={role} {...props} />;
}
