import AuthFrame from '../components/shared/AuthFrame';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, homePathFor } from '../context/AuthContext';
import { inspectInvitation, acceptInvitation } from '../services/invitationService';
import { errorMessage } from '../services/api';
import { roleLabel } from '../lib/roleLabels';
import PasswordInput from '../components/auth/PasswordInput';

export default function AcceptInvitationPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { login, logout, isAuthenticated } = useAuth();
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token') || '');
  const [invitation, setInvitation] = useState(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // Keep the bearer token only in this component's memory, never localStorage.
    navigate('/accept-invitation', { replace: true });
    const meta = document.createElement('meta');
    meta.name = 'referrer'; meta.content = 'no-referrer'; document.head.appendChild(meta);
    let active = true;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setError('Invalid invitation link. Open the full link from your email.'); setLoading(false); }
    else inspectInvitation(token).then(({ data }) => { if (active) setInvitation(data.invitation); })
      .catch(err => { if (active) setError(errorMessage(err, 'Could not check your invitation.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; meta.remove(); };
  }, [token]);
  const submit = async event => {
    event.preventDefault(); setError('');
    if (password !== confirmation) { setError('Passwords must match.'); return; }
    if (new TextEncoder().encode(password).length > 72) { setError('Password must be at most 72 UTF-8 bytes.'); return; }
    setBusy(true);
    try {
      const { data } = await acceptInvitation(token, password);
      login(data.user, data.token);
      navigate(homePathFor(data.user.role), { replace: true });
    } catch (err) { setError(errorMessage(err, 'Could not accept this invitation.')); }
    finally { setBusy(false); }
  };
  return <AuthFrame>
    <div className="auth-card space-y-5">
      <h1 className="text-2xl font-bold text-dark-100">Accept your invitation</h1>
      <p className="text-primary-400">DataSphere AI</p>
      {loading && <p role="status">Checking invitation...</p>}
      {error && <p role="alert" id="invitation-error" className="text-red-400 text-sm">{error}</p>}
      {invitation && <>
        <p className="text-dark-300">Hello {invitation.name}. Join <strong>{invitation.workspace_name}</strong> as <strong>{roleLabel(invitation.role)}</strong>.</p>
        <p className="text-sm text-dark-400">Account email: {invitation.email}</p>
        {isAuthenticated ? <div className="space-y-3"><p className="text-dark-300">Sign out of your current account before accepting this invitation.</p>
          <button className="btn-secondary" onClick={logout}>Sign out to continue</button></div>
          : <form className="space-y-4" onSubmit={submit}>
            <label className="block text-dark-300" htmlFor="invite-password">Create password</label>
            <PasswordInput id="invite-password" aria-describedby={error ? 'invitation-error' : undefined} className="input-field w-full" value={password} required minLength={8} autoComplete="new-password" disabled={busy} onChange={e => setPassword(e.target.value)} />
            <label className="block text-dark-300" htmlFor="invite-confirmation">Confirm password</label>
            <PasswordInput id="invite-confirmation" aria-describedby={error ? 'invitation-error' : undefined} className="input-field w-full" value={confirmation} required minLength={8} autoComplete="new-password" disabled={busy} onChange={e => setConfirmation(e.target.value)} />
            <button disabled={busy} className="btn-primary w-full">{busy ? 'Activating account...' : 'Accept invitation & activate account'}</button>
          </form>}
      </>}
      <Link className="text-sm text-primary-400" to="/login">Back to sign in</Link>
    </div>
  </AuthFrame>;
}
