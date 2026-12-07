import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AuthFrame from '../components/shared/AuthFrame';
import PasswordInput from '../components/auth/PasswordInput';
import api, { errorMessage } from '../services/api';

export default function PasswordRecoveryPage({ reset = false }) {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token'));
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (reset && window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, [reset]);

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { data } = await api.post(`/auth/password-reset/${reset ? 'complete' : 'request'}`,
        reset ? { token, password: value } : { email: value });
      setMessage(data.message);
      setValue('');
    } catch (err) {
      setError(errorMessage(err, 'Could not complete your request.'));
    } finally {
      setBusy(false);
    }
  };

  const invalid = reset && !/^[A-Za-z0-9_-]{43}$/.test(token || '');
  return <AuthFrame><div className="auth-card space-y-4">
    <h1 className="text-xl font-semibold">{reset ? 'Choose a new password' : 'Reset your password'}</h1>
    {error && <p role="alert" className="text-red-400">{error}</p>}
    {message && <p role="status">{message}</p>}
    {invalid && <p role="alert">This reset link is missing or invalid. <Link to="/forgot-password" className="text-primary-300 underline">Request a new link</Link>.</p>}
    {!message && !invalid && <form onSubmit={submit} className="space-y-4">
      <label className="block" htmlFor="recovery-input">{reset ? 'New password' : 'Email address'}</label>
      {reset
        ? <PasswordInput id="recovery-input" autoComplete="new-password" required minLength={8} className="input-field" value={value} onChange={e => setValue(e.target.value)} />
        : <input id="recovery-input" type="email" autoComplete="email" required className="input-field" value={value} onChange={e => setValue(e.target.value)} />}
      <button type="submit" disabled={busy} className="btn-primary">
        {busy ? 'Please wait…' : reset ? 'Save new password' : 'Send reset link'}
      </button>
    </form>}
    <Link to="/login" className="text-primary-300 inline-block">Back to sign in</Link>
  </div></AuthFrame>;
}
