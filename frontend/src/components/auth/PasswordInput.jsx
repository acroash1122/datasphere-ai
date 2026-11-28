import { useState } from 'react';

export default function PasswordInput({ id, className = '', ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input {...props} id={id} type={visible ? 'text' : 'password'} className={`${className} !pr-20`} />
      <button type="button" aria-controls={id} aria-pressed={visible} disabled={props.disabled}
        aria-label={visible ? 'Hide password' : 'Show password'}
        onClick={() => setVisible(value => !value)}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-dark-300 hover:text-primary-300 px-2 py-1 rounded focus-visible:ring-2 focus-visible:ring-primary-500">
        {visible ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}
