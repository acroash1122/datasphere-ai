import { restoreTheme } from '../lib/theme';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, render, configure } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { AuthProvider } from '../context/AuthContext';
import RegisterPage from '../pages/RegisterPage';
import LoginPage from '../pages/LoginPage';
import { renderApp, signIn, res, apiError, LocationProbe, USERS, fakeToken, ROUTER_FUTURE } from './pages.helpers';

vi.mock('../services/dashboardService', () => ({
  getDashboards: vi.fn().mockResolvedValue({ data: { dashboards: [] } }),
  getDashboard: vi.fn(),
  createDashboard: vi.fn(),
  addDashboardChart: vi.fn(),
  removeDashboardChart: vi.fn(),
  saveDashboardLayout: vi.fn(),
}));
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
import { addDashboardChart, createDashboard, getDashboard, removeDashboardChart, saveDashboardLayout } from '../services/dashboardService';
import api from '../services/api';

beforeEach(() => {
  getConnections.mockResolvedValue(res({ connections: [] }));
  getInsights.mockResolvedValue(res({ insights: [] }));
  getUsers.mockResolvedValue(res({ users: [] }));
  getAuditEvents.mockResolvedValue(res({ events: [], total: 0, page: 1, limit: 50 }));
});
afterEach(() => { sessionStorage.clear(); localStorage.clear(); vi.clearAllMocks(); });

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
  it('switches themes and restores the saved selection', () => {
    signIn('admin');
    renderApp('/connections');
    const root = document.documentElement;
    const toggle = screen.getByRole('button', { name: 'Dark mode' });
    try {
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(root.dataset.theme).toBe('dark');
      delete root.dataset.theme;
      restoreTheme();
      expect(root.dataset.theme).toBe('dark');
      fireEvent.click(toggle);
      expect(root.dataset.theme).toBe('light');
      expect(localStorage.getItem('ds-theme')).toBe('light');
    } finally {
      delete root.dataset.theme;
    }
  });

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

  it('Viewer: sidebar shows Connections + Dashboard; /chat redirects to /insights', async () => {
    signIn('viewer');
    renderApp('/chat');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/insights$/));
    expect(navLabels()).toEqual(['Connections', 'Dashboard']);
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

  it('Editor: AI Chat + Dashboard, no Users / Audit', async () => {
    signIn('editor');
    renderApp('/users');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/chat$/));
    expect(navLabels()).toEqual(['Connections', 'AI Chat', 'Dashboard']);
  });

  it('Admin sees every section and can open the audit log', async () => {
    signIn('admin');
    renderApp('/audit');
    expect(await screen.findByRole('heading', { name: 'Audit Log' })).toBeInTheDocument();
    expect(navLabels()).toEqual(['Connections', 'AI Chat', 'Dashboard', 'Users', 'Audit Log']);
    expect(screen.getByTestId('role-badge')).toHaveTextContent('Administrator');
  });

  it('lets a Viewer open the dashboard library without a create action', async () => {
    signIn('viewer');
    renderApp('/dashboard');
    expect(await screen.findByText('No dashboards yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New dashboard' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Saved Insights' })).toHaveAttribute('href', '/insights');
  });

  it('creates a dashboard for the selected connection and opens its saved detail route', async () => {
    signIn('editor');
    getConnections.mockResolvedValue(res({ connections: [{ id: 'c1', connection_name: 'Sales database', db_type: 'postgresql' }] }));
    const dashboard = { id: 'd1', name: 'Monthly sales', connection_id: 'c1', connection: { name: 'Sales database' } };
    createDashboard.mockResolvedValue(res({ dashboard }));
    getDashboard.mockResolvedValue(res({ dashboard }));
    renderApp('/dashboard');
    fireEvent.click(await screen.findByRole('button', { name: 'New dashboard' }));
    await screen.findByRole('option', { name: 'Sales database (PostgreSQL)' });
    fireEvent.change(screen.getByLabelText('Dashboard name'), { target: { value: dashboard.name } });
    fireEvent.change(screen.getByLabelText('Database connection'), { target: { value: 'c1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create dashboard' }));
    expect(await screen.findByRole('heading', { name: dashboard.name })).toBeInTheDocument();
    expect(createDashboard).toHaveBeenCalledWith({ name: dashboard.name, connection_id: 'c1' });
    expect(getDashboard).toHaveBeenCalledWith('d1');
  });

  it('offers charts from the bound connection and adds a saved chart', async () => {
    signIn('editor');
    const chart = { id: 'i1', title: 'Revenue' };
    getDashboard.mockResolvedValue(res({ dashboard: {
      id: 'd1', name: 'Monthly sales', connection_id: 'c1',
      connection: { name: 'Sales database', type: 'postgresql' }, can_edit: true, charts: [],
    } }));
    getInsights.mockResolvedValue(res({ insights: [
      { ...chart, connection_id: 'c1' }, { id: 'i2', title: 'Other data', connection_id: 'c2' },
    ] }));
    addDashboardChart.mockResolvedValue(res({ charts: [chart] }));
    renderApp('/dashboard/d1');
    fireEvent.click(await screen.findByRole('button', { name: 'Add saved chart' }));
    expect(await screen.findByRole('option', { name: 'Revenue' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Other data' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Saved chart'), { target: { value: 'i1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add chart' }));
    expect(await screen.findByRole('link', { name: 'Revenue' })).toHaveAttribute('href', '/insights/i1');
    expect(addDashboardChart).toHaveBeenCalledWith('d1', 'i1');
  });

  it('links an editor to AI Chat for the dashboard database when no charts match', async () => {
    signIn('editor');
    getDashboard.mockResolvedValue(res({ dashboard: {
      id: 'd1', name: 'Sales', connection_id: 'c1', connection: { type: 'mongodb' },
      can_edit: true, charts: [],
    } }));
    getInsights.mockResolvedValue(res({ insights: [{ id: 'i2', connection_id: 'c2' }] }));
    renderApp('/dashboard/d1');
    expect(await screen.findByRole('link', { name: 'Ask a question' })).toHaveAttribute('href', '/chat?connection=c1');
    expect(screen.queryByRole('button', { name: 'Add saved chart' })).not.toBeInTheDocument();
  });

  it('shows a read-only empty dashboard to a Viewer', async () => {
    signIn('viewer');
    getDashboard.mockResolvedValue(res({ dashboard: {
      id: 'd1', name: 'Sales', connection_id: 'c1', connection: { type: 'postgresql' },
      can_edit: false, charts: [],
    } }));
    renderApp('/dashboard/d1');
    expect(await screen.findByText('No charts on this dashboard yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add saved chart' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ask a question' })).not.toBeInTheDocument();
    expect(getInsights).not.toHaveBeenCalled();
  });

  it('confirms removal before unlinking the card', async () => {
    signIn('editor');
    getDashboard.mockResolvedValue(res({ dashboard: {
      id: 'd1', name: 'Sales', connection: { type: 'mongodb' }, can_edit: true,
      charts: [{ id: 'i1', title: 'Revenue' }],
    } }));
    removeDashboardChart.mockResolvedValue(res({ charts: [] }));
    renderApp('/dashboard/d1');
    fireEvent.click(await screen.findByLabelText('Actions for Revenue'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(removeDashboardChart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Actions for Revenue'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove from dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove chart' }));
    expect(await screen.findByText('No charts on this dashboard yet.')).toBeInTheDocument();
    expect(removeDashboardChart).toHaveBeenCalledWith('d1', 'i1');
  });

  it('saves the new chart order and width together', async () => {
    signIn('editor');
    const first = { id: 'i1', title: 'Revenue', width: 1 };
    const second = { id: 'i2', title: 'Orders', width: 1 };
    getDashboard.mockResolvedValue(res({ dashboard: {
      id: 'd1', name: 'Monthly sales', connection: { type: 'postgresql' }, can_edit: true,
      charts: [first, second],
    } }));
    saveDashboardLayout.mockResolvedValue(res({ charts: [{ ...second, width: 2 }, first] }));
    renderApp('/dashboard/d1');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit layout' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move Orders earlier' }));
    fireEvent.click(screen.getByRole('button', { name: 'Set Orders to full width' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save layout' }));
    expect(await screen.findByText('Layout saved.')).toBeInTheDocument();
    expect(saveDashboardLayout).toHaveBeenCalledWith('d1', [{ id: 'i2', width: 2 }, { id: 'i1', width: 1 }]);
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
    expect(JSON.parse(sessionStorage.getItem('ds_user')).workspace_name).toBe('Acme Workspace');
  });

  it('persists the session only when Remember me is selected', async () => {
    loginUser.mockResolvedValue(res({ token: fakeToken(), user: USERS.editor }));
    renderLogin();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'editor@acme.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Remember me/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(localStorage.getItem('ds_token')).toBeTruthy());
    expect(sessionStorage.getItem('ds_token')).toBeNull();
    expect(loginUser).toHaveBeenCalledWith({ email: 'editor@acme.test', password: 'secret123', remember: true });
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
