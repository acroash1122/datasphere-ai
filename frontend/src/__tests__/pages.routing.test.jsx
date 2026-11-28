import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, render, configure } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { AuthProvider } from '../context/AuthContext';
import RegisterPage from '../pages/RegisterPage';
import LoginPage from '../pages/LoginPage';
import { renderApp, signIn, res, apiError, LocationProbe, USERS, fakeToken, ROUTER_FUTURE } from './pages.helpers';

vi.mock('../services/authService', () => ({ registerUser: vi.fn(), loginUser: vi.fn() }));
vi.mock('../services/modelService', () => ({ getModelStatus: vi.fn().mockResolvedValue({ data: { state: 'ready', model_loaded: true } }) }));
vi.mock('../services/invitationService', () => ({ getInvitations: vi.fn().mockResolvedValue({ data: { invitations: [], total: 0 } }) }));
vi.mock('../services/conversationService', () => ({ getConversations: vi.fn().mockResolvedValue({ data: { conversations: [], total: 0 } }) }));
vi.mock('../services/connectionService', () => ({
  getConnections: vi.fn(), createConnection: vi.fn(), updateConnection: vi.fn(),
  deleteConnection: vi.fn(), getSchema: vi.fn(), refreshSchema: vi.fn(),
}));
vi.mock('../services/insightService', () => ({
  getInsights: vi.fn(), getInsight: vi.fn(), createInsight: vi.fn(), deleteInsight: vi.fn(),
}));
vi.mock('../services/userService', () => ({
  getUsers: vi.fn(), createUser: vi.fn(), updateUserRole: vi.fn(), updateUserStatus: vi.fn(), deleteUser: vi.fn(),
}));
vi.mock('../services/auditService', () => ({ getAuditEvents: vi.fn(), getTrace: vi.fn(), exportAuditCsv: vi.fn() }));

import { registerUser, loginUser } from '../services/authService';
import { getConnections } from '../services/connectionService';
import { getInsights } from '../services/insightService';
import { getUsers } from '../services/userService';
import { getAuditEvents } from '../services/auditService';
import api from '../services/api';

beforeEach(() => {
  getConnections.mockResolvedValue(res({ connections: [] }));
  getInsights.mockResolvedValue(res({ insights: [] }));
  getUsers.mockResolvedValue(res({ users: [] }));
  getAuditEvents.mockResolvedValue(res({ events: [], total: 0, page: 1, limit: 50 }));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

// Lazy routes + a shared, busy dev machine: give page tests headroom
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 8_000 });

const navLabels = () => within(screen.getByRole('navigation', { name: 'Main' }))
  .getAllByRole('link').map(a => a.textContent.trim());

function HistoryBack() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Browser back</button>;
}

describe('routing + permission guards', () => {
  it('logout clears the session and browser back cannot reopen a protected page', async () => {
    signIn('editor');
    renderApp('/chat', <HistoryBack />);
    expect(await screen.findByRole('heading', { name: 'AI Query Chat' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Sign Out/ }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
    expect(localStorage.getItem('ds_token')).toBeNull();
    expect(localStorage.getItem('ds_user')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
    expect(screen.queryByRole('heading', { name: 'AI Query Chat' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('sends an anonymous visitor to /login', async () => {
    renderApp('/chat');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
  });

  it('treats an expired token as signed out', async () => {
    signIn('admin', -60);
    renderApp('/connections');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
    expect(localStorage.getItem('ds_token')).toBeNull();
  });

  it('Viewer: sidebar shows Connections + Saved Insights; /chat redirects to /insights', async () => {
    signIn('viewer');
    renderApp('/chat');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/insights$/));
    expect(navLabels()).toEqual(['Connections', 'Saved Insights']);
    expect(screen.getByTestId('workspace-name')).toHaveTextContent('Acme Workspace');
    expect(screen.getByTestId('role-badge')).toHaveTextContent('Viewer');
  });

  it('Viewer can open the schema viewer and is kept out of /audit and /users', async () => {
    signIn('viewer');
    const { unmount } = renderApp('/audit');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/insights$/));
    unmount();
    renderApp('/users');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/insights$/));
  });

  it('Editor: AI Chat + Saved Insights, no Users / Audit', async () => {
    signIn('editor');
    renderApp('/users');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/chat$/));
    expect(navLabels()).toEqual(['Connections', 'AI Chat', 'Saved Insights']);
  });

  it('Admin sees every section and can open the audit log', async () => {
    signIn('admin');
    renderApp('/audit');
    expect(await screen.findByRole('heading', { name: 'Audit Log' })).toBeInTheDocument();
    expect(navLabels()).toEqual(['Connections', 'AI Chat', 'Saved Insights', 'Users', 'Audit Log']);
    expect(screen.getByTestId('role-badge')).toHaveTextContent('Administrator');
  });

  it('redirects the old /dashboard placeholder to /insights', async () => {
    signIn('admin');
    renderApp('/dashboard');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/insights$/));
    expect(await screen.findByRole('heading', { name: 'Saved Insights' })).toBeInTheDocument();
    expect(screen.queryByText(/Coming Soon/i)).not.toBeInTheDocument();
  });

  it.each([
    ['admin', '/connections'],
    ['editor', '/chat'],
    ['viewer', '/insights'],
  ])('/ sends a signed-in %s to %s', async (role, home) => {
    signIn(role);
    renderApp('/');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(new RegExp(`^${home}$`)));
  });
});

describe('LoginPage', () => {
  const renderLogin = () => render(
    <MemoryRouter initialEntries={['/login']} future={ROUTER_FUTURE}>
      <AuthProvider><LoginPage /><LocationProbe /></AuthProvider>
    </MemoryRouter>,
  );

  it('shows and hides a password without changing it or submitting the form', () => {
    renderLogin();
    const password = screen.getByLabelText('Password');
    fireEvent.change(password, { target: { value: 'private-password' } });
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(password).toHaveValue('private-password');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
    expect(loginUser).not.toHaveBeenCalled();
  });

  it('sends an Editor to /chat after login and stores workspace_name', async () => {
    loginUser.mockResolvedValue(res({ token: fakeToken(), user: USERS.editor }));
    const { container } = renderLogin();
    fireEvent.change(container.querySelector('input[name=email]'), { target: { value: 'editor@acme.test' } });
    fireEvent.change(container.querySelector('input[name=password]'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/chat'));
    expect(JSON.parse(localStorage.getItem('ds_user')).workspace_name).toBe('Acme Workspace');
  });

  it('shows the server error on bad credentials', async () => {
    loginUser.mockRejectedValue(apiError(401, 'Invalid email or password'));
    const { container } = renderLogin();
    fireEvent.change(container.querySelector('input[name=email]'), { target: { value: 'x@acme.test' } });
    fireEvent.change(container.querySelector('input[name=password]'), { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
  });
});

describe('RegisterPage', () => {
  it('allows password visibility to be toggled during registration', () => {
    render(<MemoryRouter future={ROUTER_FUTURE}><AuthProvider><RegisterPage /></AuthProvider></MemoryRouter>);
    const password = screen.getByLabelText('Password');
    fireEvent.change(password, { target: { value: 'private-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(password).toHaveValue('private-password');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
    expect(registerUser).not.toHaveBeenCalled();
  });

  it('explains the new workspace + Admin role and never calls /auth/user-count', async () => {
    const get = vi.spyOn(api, 'get');
    registerUser.mockResolvedValue(res({ token: fakeToken(), user: { ...USERS.admin, workspace_name: "Sara's Workspace" } }));
    render(
      <MemoryRouter initialEntries={['/register']} future={ROUTER_FUTURE}>
        <AuthProvider><RegisterPage /><LocationProbe /></AuthProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('workspace-info')).toHaveTextContent(/You become its Administrator/);
    fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: 'Sara' } });
    expect(screen.getByTestId('workspace-info')).toHaveTextContent("Registering creates Sara's Workspace");
    expect(screen.queryByText(/You will be assigned/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sara@acme.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'longpassword' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Workspace' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/connections'));
    expect(registerUser).toHaveBeenCalledWith({ name: 'Sara', email: 'sara@acme.test', password: 'longpassword' });
    expect(get).not.toHaveBeenCalled();
    get.mockRestore();
  });
});
