import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import AuditPage from '../pages/AuditPage';
import UsersPage from '../pages/UsersPage';
vi.mock('../services/invitationService', () => ({ getInvitations: vi.fn().mockResolvedValue({ data: { invitations: [], total: 0 } }) }));
import { renderPage, signIn, res, apiError, USERS } from './pages.helpers';

vi.mock('../services/auditService', () => ({ getAuditEvents: vi.fn(), getTrace: vi.fn(), exportAuditCsv: vi.fn() }));
vi.mock('../services/userService', () => ({
  getUsers: vi.fn(), createUser: vi.fn(), updateUserRole: vi.fn(), updateUserStatus: vi.fn(), deleteUser: vi.fn(),
}));
import { getAuditEvents, getTrace, exportAuditCsv } from '../services/auditService';
import { getUsers, deleteUser, updateUserRole } from '../services/userService';
import api from '../services/api';

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 8_000 });

const TRACE = '55555555-5555-5555-5555-555555555555';
const ev = (id, event_type, severity, payload = {}, extra = {}) => ({
  id, trace_id: TRACE, event_type, severity, user_id: 'u-editor', user_name: 'Eli Editor',
  connection_id: 'c-1', payload, latency_ms: null, created_at: '2026-10-12T10:00:00Z', ...extra,
});

const blockedJourney = [
  ev(1, 'QUESTION', 'INFO', { question: 'delete all cancelled orders' }),
  ev(2, 'INTENT', 'INFO', { intent: 'UNKNOWN', confidence: 0.81 }, { latency_ms: 12 }),
  ev(3, 'GENERATED', 'INFO', { sql: "DELETE FROM orders WHERE status = 'cancelled'" }, { latency_ms: 2400 }),
  ev(4, 'BLOCKED', 'SECURITY', { status: 'BLOCKED', errors: ['DELETE statements are not allowed'] }, { latency_ms: 3 }),
];

beforeEach(() => {
  getUsers.mockResolvedValue(res({ users: [
    { ...USERS.admin, status: 'ACTIVE', created_at: '2026-10-01T00:00:00Z' },
    { ...USERS.editor, status: 'ACTIVE', created_at: '2026-10-02T00:00:00Z' },
  ] }));
  getAuditEvents.mockResolvedValue(res({ events: [...blockedJourney].reverse(), total: 120, page: 1, limit: 50 }));
  getTrace.mockResolvedValue(res({ events: blockedJourney }));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

describe('AuditPage', () => {
  beforeEach(() => signIn('admin'));

  it('lists events with severity chips and pages 50 at a time', async () => {
    renderPage(<AuditPage />, { route: '/audit', path: '/audit' });
    expect(await screen.findAllByTestId('audit-row')).toHaveLength(4);
    expect(getAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, limit: 50 }));
    expect(screen.getByTestId('audit-range')).toHaveTextContent('Showing 1–50 of 120');
    const security = screen.getAllByTestId('severity-chip').find(c => c.textContent === 'SECURITY');
    expect(security.className).toMatch(/red/);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(getAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    expect(await screen.findByText('Page 2 of 3')).toBeInTheDocument();
  });

  it('applies filters (severity, event, user, dates, trace id)', async () => {
    renderPage(<AuditPage />, { route: '/audit', path: '/audit' });
    await screen.findAllByTestId('audit-row');
    await waitFor(() => expect(within(screen.getByLabelText('User')).getByRole('option', { name: 'Eli Editor' })).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'SECURITY' } });
    fireEvent.change(screen.getByLabelText('Event type'), { target: { value: 'BLOCKED' } });
    fireEvent.change(screen.getByLabelText('User'), { target: { value: 'u-editor' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-10-12' } });
    fireEvent.change(screen.getByLabelText('Trace ID'), { target: { value: ` ${TRACE} ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => expect(getAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      severity: 'SECURITY', event_type: 'BLOCKED', user_id: 'u-editor', trace_id: TRACE, page: 1, limit: 50,
      from: new Date('2026-10-01T00:00:00').toISOString(),
      to: new Date('2026-10-12T23:59:59.999').toISOString(),
    })));
  });

  it('"Security events" shortcut filters to SECURITY', async () => {
    renderPage(<AuditPage />, { route: '/audit', path: '/audit' });
    await screen.findAllByTestId('audit-row');
    fireEvent.click(screen.getByRole('button', { name: 'Security events' }));
    await waitFor(() => expect(getAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({ severity: 'SECURITY' })));
  });

  it('clicking a trace id opens the ordered journey with pretty-printed payloads', async () => {
    renderPage(<AuditPage />, { route: '/audit', path: '/audit' });
    const rows = await screen.findAllByTestId('audit-row');
    fireEvent.click(within(rows[0]).getByRole('button', { name: /55555555/ }));

    const drawer = await screen.findByRole('dialog', { name: 'Trace journey' });
    expect(getTrace).toHaveBeenCalledWith(TRACE);
    const steps = await within(drawer).findAllByTestId('trace-event');
    expect(steps.map(s => s.textContent)).toEqual([
      expect.stringContaining('Prompt'), expect.stringContaining('Intent'),
      expect.stringContaining('SQL generated'), expect.stringContaining('Blocked'),
    ]);
    expect(within(drawer).getByText('“delete all cancelled orders”')).toBeInTheDocument();
    expect(within(steps[2]).getByText("DELETE FROM orders WHERE status = 'cancelled'")).toBeInTheDocument();
    const payloads = within(drawer).getAllByTestId('trace-payload');
    expect(payloads[payloads.length - 1].textContent).toBe(JSON.stringify(blockedJourney[3].payload, null, 2));

    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Trace journey' })).not.toBeInTheDocument();
  });

  it('opens the trace from ?trace_id= and pre-fills the filter', async () => {
    renderPage(<AuditPage />, { route: '/audit', path: `/audit?trace_id=${TRACE}` });
    expect(await screen.findByRole('dialog', { name: 'Trace journey' })).toBeInTheDocument();
    expect(getAuditEvents).toHaveBeenCalledWith(expect.objectContaining({ trace_id: TRACE }));
  });

  it('exports CSV with the active filters', async () => {
    exportAuditCsv.mockResolvedValue('audit-log-2026-10-13.csv');
    renderPage(<AuditPage />, { route: '/audit', path: '/audit' });
    await screen.findAllByTestId('audit-row');
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'WARN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
    await waitFor(() => expect(exportAuditCsv).toHaveBeenCalledWith(expect.objectContaining({ severity: 'WARN' })));
    const params = exportAuditCsv.mock.calls[0][0];
    expect(params).not.toHaveProperty('page');
    expect(await screen.findByTestId('toast')).toHaveTextContent('Exported audit-log-2026-10-13.csv');
  });
});

describe('auditService.exportAuditCsv', () => {
  it('downloads through axios (auth header) as a blob, dropping empty filters', async () => {
    const actual = await vi.importActual('../services/auditService');
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: new Blob(['id,event_type\n'], { type: 'text/csv' }),
      headers: { 'content-disposition': 'attachment; filename="audit-export.csv"' },
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const name = await actual.exportAuditCsv({ severity: 'SECURITY', user_id: '', trace_id: '' });
    expect(get).toHaveBeenCalledWith('/audit/export.csv', { params: { severity: 'SECURITY' }, responseType: 'blob' });
    expect(name).toBe('audit-export.csv');
    expect(click).toHaveBeenCalledTimes(1);
    get.mockRestore(); click.mockRestore();
  });
});

describe('UsersPage (workspace-scoped)', () => {
  beforeEach(() => signIn('admin'));

  it('shows "cannot remove the last admin" from the server instead of an alert', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    deleteUser.mockRejectedValue(apiError(400, 'Cannot remove the last admin of the workspace'));
    renderPage(<UsersPage />, { route: '/users', path: '/users' });
    expect(await screen.findByText(/members? in Acme Workspace/)).toBeInTheDocument();
    const row = screen.getByText('Eli Editor').closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByTestId('action-error')).toHaveTextContent('Cannot remove the last admin of the workspace');
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it('keeps the old role when a demotion is refused', async () => {
    updateUserRole.mockRejectedValue(apiError(400, 'Cannot demote the last admin'));
    renderPage(<UsersPage />, { route: '/users', path: '/users' });
    const row = (await screen.findByText('Eli Editor')).closest('tr');
    fireEvent.change(within(row).getByRole('combobox'), { target: { value: 'ROLE_VIEWER' } });
    expect(await screen.findByTestId('action-error')).toHaveTextContent('Cannot demote the last admin');
    expect(within(row).getByRole('combobox')).toHaveValue('ROLE_EDITOR');
  });
});
