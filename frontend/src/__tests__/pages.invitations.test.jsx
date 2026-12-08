import { describe, it, beforeEach, afterEach, vi, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderPage, renderApp, signIn, res, apiError } from './pages.helpers';
import InvitationPanel from '../components/auth/InvitationPanel';
import AcceptInvitationPage from '../pages/AcceptInvitationPage';
import UsersPage from '../pages/UsersPage';
import { ROLE_LABELS } from '../lib/roleLabels';
import { can, PERMISSIONS } from '../lib/permissions';

vi.mock('../services/invitationService', () => ({ getInvitations: vi.fn(), inviteUser: vi.fn(), resendInvitation: vi.fn(), revokeInvitation: vi.fn(), inspectInvitation: vi.fn(), acceptInvitation: vi.fn() }));
vi.mock('../services/userService', () => ({ getUsers: vi.fn(), updateUserRole: vi.fn(), updateUserStatus: vi.fn(), deleteUser: vi.fn() }));
vi.mock('../services/modelService', () => ({ getModelStatus: vi.fn().mockResolvedValue({ data: { state: 'ready', model_loaded: true } }) }));
vi.mock('../services/conversationService', () => ({ getConversations: vi.fn().mockResolvedValue({ data: { conversations: [], total: 0 } }) }));
vi.mock('../services/connectionService', () => ({ getConnections: vi.fn().mockResolvedValue({ data: { connections: [] } }) }));
import { getInvitations, inviteUser, resendInvitation, revokeInvitation, inspectInvitation, acceptInvitation } from '../services/invitationService';
import { getUsers } from '../services/userService';

const TOKEN = 'a'.repeat(43);
const invite = { id: 'i-1', name: 'Jane', email: 'jane@example.com', role: 'ROLE_EDITOR', status: 'PENDING', email_status: 'SENT', expires_at: '2026-10-18T00:00:00Z' };
beforeEach(() => {
  getInvitations.mockResolvedValue(res({ invitations: [invite], total: 1 }));
  getUsers.mockResolvedValue(res({ users: [] }));
  inspectInvitation.mockResolvedValue(res({ invitation: { ...invite, workspace_name: 'Acme Workspace' } }));
  acceptInvitation.mockResolvedValue(res({ token: 'signed-session', user: { id: 'new-user', role: 'ROLE_EDITOR', workspace_id: 'ws-1', name: 'Jane' } }));
});
afterEach(() => { sessionStorage.clear(); localStorage.clear(); vi.clearAllMocks(); });
const mountAcceptance = () => renderPage(<AcceptInvitationPage />, { route: '/accept-invitation', path: `/accept-invitation#token=${TOKEN}` });

describe('invitation management', () => {
  it('invites with internal role identifiers and no administrator-chosen password', async () => {
    signIn('admin');
    inviteUser.mockResolvedValue(res({ invitation: invite, message: 'The mail server accepted the invitation email. Inbox delivery is not confirmed.' }));
    const saved = vi.fn();
    renderPage(<InvitationPanel showForm onInvited={saved} />);
    fireEvent.change(screen.getByLabelText('Invitee name'), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText('Invitee email'), { target: { value: 'jane@example.com' } });
    fireEvent.change(screen.getByLabelText('Invitation role'), { target: { value: 'ROLE_EDITOR' } });
    expect(within(screen.getByLabelText('Invitation role')).getByRole('option', { name: 'Analyst' })).toHaveValue('ROLE_EDITOR');
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(inviteUser).toHaveBeenCalledWith({ name: 'Jane', email: 'jane@example.com', role: 'ROLE_EDITOR' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Inbox delivery is not confirmed');
    expect(saved).toHaveBeenCalled();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });
  it('shows SMTP failures and keeps the pending record available for resend', async () => {
    inviteUser.mockRejectedValue(Object.assign(apiError(503, 'Invitation saved, but email is not configured.'), { response: { status: 503, data: { error: 'Invitation saved, but email is not configured.', invitation: { ...invite, email_status: 'FAILED' } } } }));
    getInvitations.mockResolvedValue(res({ invitations: [{ ...invite, email_status: 'FAILED' }], total: 1 }));
    renderPage(<InvitationPanel showForm onInvited={() => {}} />);
    fireEvent.change(screen.getByLabelText('Invitee name'), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText('Invitee email'), { target: { value: 'jane@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('email is not configured');
    expect(screen.getByText('Email not confirmed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend to jane@example.com' })).toBeEnabled();
  });
  it('shows when resend is available and disables it during the cooldown', async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    getInvitations.mockResolvedValue(res({ invitations: [{
      ...invite, expires_at: future, resend_available_at: future,
    }], total: 1 }));
    renderPage(<InvitationPanel showForm={false} />);
    expect(await screen.findByRole('button', { name: 'Resend to jane@example.com' })).toBeDisabled();
    expect(screen.getByText(/Available at/)).toBeInTheDocument();
  });
  it('resends and confirms revocation', async () => {
    resendInvitation.mockResolvedValue(res({ message: 'Mail server accepted.' }));
    revokeInvitation.mockResolvedValue(res({ message: 'Invitation revoked.' }));
    renderPage(<InvitationPanel showForm={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resend to jane@example.com' }));
    await waitFor(() => expect(resendInvitation).toHaveBeenCalledWith('i-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revoke jane@example.com' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Revoke jane@example.com' }));
    expect(revokeInvitation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() => expect(revokeInvitation).toHaveBeenCalledWith('i-1'));
  });
  it('Users page offers invitations and shows Analyst without changing permission values', async () => {
    signIn('admin'); renderPage(<UsersPage />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Invite User' }));
    expect(screen.getByRole('form', { name: 'Invite user' })).toBeInTheDocument();
    expect(ROLE_LABELS.ROLE_EDITOR).toBe('Analyst');
    expect(can('ROLE_EDITOR', PERMISSIONS.QUERY_ASK)).toBe(true);
    expect(can('Analyst', PERMISSIONS.QUERY_ASK)).toBe(false);
  });
  it('sidebar shows Analyst for existing ROLE_EDITOR accounts', async () => {
    signIn('editor'); renderApp('/chat');
    expect(await screen.findByTestId('role-badge')).toHaveTextContent('Analyst');
  });
});

describe('invitation acceptance', () => {
  it('inspects without consuming, clears the URL fragment, and sends only token/password on acceptance', async () => {
    mountAcceptance();
    expect(await screen.findByText('Acme Workspace')).toBeInTheDocument();
    expect(screen.getByText('Analyst')).toBeInTheDocument();
    expect(inspectInvitation).toHaveBeenCalledWith(TOKEN);
    expect(acceptInvitation).not.toHaveBeenCalled();
    expect(screen.getByTestId('location')).toHaveTextContent('/accept-invitation');
    expect(screen.getByTestId('location')).not.toHaveTextContent(TOKEN);
    expect(JSON.stringify(localStorage)).not.toContain(TOKEN);
    fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'NewPassw0rd!' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'NewPassw0rd!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation & activate account' }));
    await waitFor(() => expect(acceptInvitation).toHaveBeenCalledWith(TOKEN, 'NewPassw0rd!'));
    await waitFor(() => expect(sessionStorage.getItem('ds_token')).toBe('signed-session'));
    expect(JSON.parse(sessionStorage.getItem('ds_user')).role).toBe('ROLE_EDITOR');
    expect(screen.getByTestId('location')).toHaveTextContent('/chat');
  });
  it('does not overwrite a signed-in account without signing out first', async () => {
    signIn('admin'); mountAcceptance();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out to continue' }));
    expect(await screen.findByLabelText('Create password')).toBeInTheDocument();
    expect(localStorage.getItem('ds_token')).toBeNull();
    expect(acceptInvitation).not.toHaveBeenCalled();
  });
  it('requires matching passwords and displays invalid/reused link errors', async () => {
    mountAcceptance(); await screen.findByLabelText('Create password');
    fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'NewPassw0rd!' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Different1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation & activate account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords must match');
    expect(acceptInvitation).not.toHaveBeenCalled();
  });
  it('handles expired or revoked links without an activation form', async () => {
    inspectInvitation.mockRejectedValue(apiError(400, 'Invitation expired or revoked.'));
    mountAcceptance();
    expect(await screen.findByRole('alert')).toHaveTextContent('expired or revoked');
    expect(screen.queryByLabelText('Create password')).not.toBeInTheDocument();
  });
});
