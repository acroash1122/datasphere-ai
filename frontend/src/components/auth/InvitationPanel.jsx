import { useEffect, useState } from 'react';
import { getInvitations, inviteUser, resendInvitation, revokeInvitation } from '../../services/invitationService';
import { ROLE_OPTIONS, roleLabel } from '../../lib/roleLabels';
import { errorMessage } from '../../services/api';

const emptyForm = { name: '', email: '', role: 'ROLE_VIEWER' };
const mailLabels = { SENT: 'Mail server accepted', FAILED: 'Email not confirmed', SENDING: 'Email submission pending' };

const stateLabels = { PENDING: 'Pending', EXPIRED: 'Expired', ACCEPTED: 'Accepted', REVOKED: 'Revoked' };
const mailHints = {
  SENT: 'Inbox delivery is unconfirmed.',
  FAILED: 'The link is disabled. Check mail settings before resending.',
  SENDING: 'Waiting for a response from the mail server.',
};

export default function InvitationPanel({ showForm, onInvited }) {
  const [form, setForm] = useState(emptyForm);
  const [invitations, setInvitations] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState(null);
  const [now, setNow] = useState(Date.now);
  const nextUpdate = Math.min(...invitations
    .filter(invitation => invitation.status === 'PENDING' || invitation.status === 'EXPIRED')
    .flatMap(invitation => [Date.parse(invitation.resend_available_at), Date.parse(invitation.expires_at)])
    .filter(timestamp => timestamp > now));

  useEffect(() => {
    if (!Number.isFinite(nextUpdate)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(nextUpdate - Date.now(), 1), 2147483647));
    return () => clearTimeout(timer);
  }, [nextUpdate, now]);
  const load = async (nextPage = 1) => {
    const { data } = await getInvitations(nextPage);
    setInvitations(prev => nextPage === 1 ? data.invitations : [...prev, ...data.invitations]);
    setPage(nextPage); setTotal(data.total);
  };
  useEffect(() => { let active = true;
    getInvitations().then(({ data }) => { if (active) { setInvitations(data.invitations); setTotal(data.total); } })
      .catch(err => { if (active) setError(errorMessage(err, 'Could not load invitations.')); });
    return () => { active = false; };
  }, []);
  const action = async (key, request, creating = false) => {
    setBusy(key); setError(''); setNotice('');
    try {
      const { data } = await request();
      setNotice(data.message);
      if (creating) { setForm(emptyForm); onInvited(); }
    } catch (err) {
      setError(errorMessage(err, 'Invitation request failed. Refresh the list before resending.'));
      if (creating && err.response?.data?.invitation) { setForm(emptyForm); onInvited(); }
    } finally {
      try { await load(); } catch { setError(previous => previous || 'Could not refresh invitations. Reload this page.'); }
      setBusy(''); setConfirm(null);
    }
  };
  return <section className="card space-y-4 invitation-panel" aria-label="Workspace invitations">
    <h2 className="text-lg font-semibold text-dark-100">Email invitations</h2>
    <p className="text-sm text-dark-400">Invite teammates to this workspace. They choose their own password using a single-use email link.</p>
    {error && <p role="alert" id="invitation-panel-error" className="text-sm text-red-400">{error}</p>}
    {notice && <p role="status" className="text-sm text-green-400">{notice}</p>}
    {showForm && <form aria-label="Invite user" className="grid grid-cols-1 md:grid-cols-3 gap-4"
      onSubmit={e => { e.preventDefault(); action('create', () => inviteUser(form), true); }}>
      <label className="text-sm text-dark-300">Invitee name
        <input aria-describedby={error ? 'invitation-panel-error' : undefined} className="input-field w-full mt-1" name="name" value={form.name} maxLength={200} required disabled={!!busy}
          onChange={e => setForm({ ...form, name: e.target.value })} autoComplete="name" />
      </label>
      <label className="text-sm text-dark-300">Invitee email
        <input aria-describedby={error ? 'invitation-panel-error' : undefined} className="input-field w-full mt-1" type="email" name="email" value={form.email} maxLength={255} required disabled={!!busy}
          onChange={e => setForm({ ...form, email: e.target.value })} autoComplete="email" />
      </label>
      <label className="text-sm text-dark-300">Invitation role
        <select aria-describedby={error ? 'invitation-panel-error' : undefined} className="input-field w-full mt-1" value={form.role} disabled={!!busy} onChange={e => setForm({ ...form, role: e.target.value })}>
          {ROLE_OPTIONS.map(role => <option key={role.value} value={role.value}>{role.label}</option>)}
        </select>
      </label>
      <button className="btn-primary md:col-span-3" disabled={!!busy}>{busy === 'create' ? 'Submitting email...' : 'Send invitation'}</button>
    </form>}
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Workspace invitations"><table className="w-full min-w-[640px] text-sm text-left"><caption className="sr-only">Workspace invitations, delivery status and available actions</caption>
      <thead className="text-dark-400"><tr>{['Invitee', 'Role', 'State', 'Email', 'Expires', 'Actions'].map(name => <th scope="col" key={name} className="p-2">{name}</th>)}</tr></thead>
      <tbody>{invitations.map(invitation => {
        const state = invitation.status === 'PENDING' && Date.parse(invitation.expires_at) <= now ? 'EXPIRED' : invitation.status;
        const canResend = state === 'PENDING' || state === 'EXPIRED';
        const resendAt = Date.parse(invitation.resend_available_at);
        const waiting = resendAt > now;
        return <tr key={invitation.id} className="border-t border-dark-700 text-dark-300">
        <td className="p-2">{invitation.name}<div className="text-xs text-muted">{invitation.email}</div></td>
        <td className="p-2">{roleLabel(invitation.role)}</td><td className="p-2">{stateLabels[state] ?? state}</td>
        <td className="p-2">{mailLabels[invitation.email_status]}
          {state === 'PENDING' && <div className="text-xs text-muted">{mailHints[invitation.email_status]}</div>}
        </td>
        <td className="p-2">{new Date(invitation.expires_at).toLocaleString()}</td>
        <td className="p-2">{canResend && <div className="flex flex-wrap items-center gap-3">
          <button className="text-primary-300" aria-label={`Resend to ${invitation.email}`} disabled={!!busy || waiting}
            onClick={() => action(invitation.id, () => resendInvitation(invitation.id))}>Resend</button>
          {waiting && <span className="text-xs text-muted">Available at {new Date(resendAt).toLocaleTimeString()}</span>}
          {confirm === invitation.id ? <>
            <button className="text-red-400" disabled={!!busy} onClick={() => action(invitation.id, () => revokeInvitation(invitation.id))}>Confirm revoke</button>
            <button disabled={!!busy} onClick={() => setConfirm(null)}>Cancel</button>
          </> : <button disabled={!!busy} aria-label={`Revoke ${invitation.email}`} onClick={() => setConfirm(invitation.id)}>Revoke</button>}
        </div>}</td>
      </tr>;
      })}</tbody>
    </table></div>
    {!invitations.length && <p className="text-sm text-muted">No invitations yet.</p>}
    {invitations.length < total && <button className="btn-secondary" disabled={!!busy} onClick={() => load(page + 1).catch(err => setError(errorMessage(err)))}>More invitations</button>}
  </section>;
}
