import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import ConnectionPage from '../pages/ConnectionPage';
import SchemaPage from '../pages/SchemaPage';
import { isCloudHost } from '../components/connections/cloudHosts';
import { renderPage, signIn, res, apiError } from './pages.helpers';

vi.mock('../services/connectionService', () => ({
  getConnections: vi.fn(), createConnection: vi.fn(), updateConnection: vi.fn(),
  deleteConnection: vi.fn(), getSchema: vi.fn(), refreshSchema: vi.fn(),
}));
import {
  getConnections, createConnection, updateConnection, deleteConnection, getSchema, refreshSchema,
} from '../services/connectionService';

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 8_000 });

const demo = {
  id: 'c-1', connection_name: 'Sales Demo', db_type: 'postgresql', host: 'localhost', port: 5433,
  database_name: 'datasphere_demo', db_username: 'datasphere_ro', ssl: false, status: 'CONNECTED',
  privilege_warning: null, last_synced_at: new Date().toISOString(), created_at: '2026-10-01T10:00:00Z',
};
const superuser = { ...demo, id: 'c-2', connection_name: 'Superuser DB', db_username: 'postgres',
  privilege_warning: 'Role postgres can INSERT/UPDATE/DELETE on 4 tables' };

beforeEach(() => {
  getConnections.mockResolvedValue(res({ connections: [demo, superuser] }));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

const cardFor = name => screen.getByText(name).closest('[data-testid="connection-card"]');

const toggleDetails = name => {
  const button = within(cardFor(name)).getByRole('button', { name: `Details for ${name}` });
  fireEvent.click(button);
  return button;
};

describe('cloud host detection', () => {
  it.each([
    ['db.abcd.supabase.co', true],
    ['aws-0-eu.pooler.supabase.com', true],
    ['ep-cool-1.eu-central-1.aws.neon.tech', true],
    ['mydb.cluster-xyz.us-east-1.rds.amazonaws.com', true],
    ['localhost', false],
    ['192.168.1.20', false],
    ['', false],
  ])('%s → %s', (host, expected) => expect(isCloudHost(host)).toBe(expected));
});

describe('ConnectionPage — Admin', () => {
  beforeEach(() => signIn('admin'));

  it('shows the essentials and reveals technical details and maintenance actions on demand', async () => {
    renderPage(<ConnectionPage />);
    expect(await screen.findByText('Sales Demo')).toBeInTheDocument();
    expect(within(cardFor('Sales Demo')).getByText('CONNECTED')).toBeInTheDocument();
    const sales = within(cardFor('Sales Demo'));
    expect(sales.getByText('PostgreSQL')).toBeVisible();
    expect(sales.getByText('just now')).not.toBeVisible();
    expect(sales.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    const toggle = toggleDetails('Sales Demo');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(sales.getByText('just now')).toBeVisible();
    expect(sales.getByRole('button', { name: 'Edit' })).toBeVisible();
    toggleDetails('Sales Demo');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(sales.getByText('just now')).not.toBeVisible();
    expect(within(cardFor('Sales Demo')).queryByTestId('privilege-warning')).not.toBeInTheDocument();
    const warning = within(cardFor('Superuser DB')).getByTestId('privilege-warning');
    expect(warning).not.toBeVisible();
    toggleDetails('Superuser DB');
    expect(warning).toBeVisible();
    expect(warning).toHaveTextContent('This user can modify data — use a read-only role such as datasphere_ro');
    expect(within(cardFor('Sales Demo')).getByRole('link', { name: 'Ask AI' })).toHaveAttribute('href', '/chat?connection=c-1');
    expect(within(cardFor('Sales Demo')).getByRole('link', { name: 'View schema' })).toHaveAttribute('href', '/schema/c-1');
  });

  it('creates a connection; SSL turns on by itself for a cloud host', async () => {
    createConnection.mockResolvedValue(res({
      connection: { ...demo, id: 'c-3', connection_name: 'Neon' }, schema_table_count: 4,
      privilege_warning: 'Role owner can modify data',
    }));
    renderPage(<ConnectionPage />);
    fireEvent.click(await screen.findByRole('button', { name: /New Connection/ }));

    const form = screen.getByTestId('connection-form');
    const ssl = within(form).getByRole('switch', { name: 'Require SSL' });
    expect(ssl).toHaveAttribute('aria-checked', 'false');
    fireEvent.change(within(form).getByLabelText('Host'), { target: { value: 'ep-x.eu-central-1.aws.neon.tech' } });
    expect(ssl).toHaveAttribute('aria-checked', 'true');

    fireEvent.change(within(form).getByLabelText('Connection Name'), { target: { value: 'Neon' } });
    fireEvent.change(within(form).getByLabelText('Database Name'), { target: { value: 'neondb' } });
    fireEvent.change(within(form).getByLabelText('Username'), { target: { value: 'owner' } });
    fireEvent.change(within(form).getByLabelText('Password'), { target: { value: 'p@ss:word' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Connect & Extract Schema' }));

    await waitFor(() => expect(createConnection).toHaveBeenCalledWith({
      connection_name: 'Neon', host: 'ep-x.eu-central-1.aws.neon.tech', port: 5432,
      database_name: 'neondb', db_username: 'owner', db_password: 'p@ss:word', ssl: true,
    }));
    expect(await screen.findByTestId('create-success')).toHaveTextContent('4 tables extracted');
    expect(within(screen.getByTestId('create-success')).getByTestId('privilege-warning')).toBeInTheDocument();
    const messages = within(screen.getByTestId('create-success'));
    expect(messages.getAllByRole('button', { name: 'Dismiss notification' })).toHaveLength(2);
    fireEvent.click(messages.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    expect(messages.queryByText(/4 tables extracted/)).not.toBeInTheDocument();
    expect(messages.getByTestId('privilege-warning')).toBeInTheDocument();
    fireEvent.click(messages.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByTestId('create-success')).not.toBeInTheDocument();
    expect(cardFor('Sales Demo')).toBeInTheDocument();
  });

  it('a manual SSL choice is not overridden by later host edits', async () => {
    renderPage(<ConnectionPage />);
    fireEvent.click(await screen.findByRole('button', { name: /New Connection/ }));
    const form = screen.getByTestId('connection-form');
    const ssl = within(form).getByRole('switch', { name: 'Require SSL' });
    fireEvent.click(ssl);
    expect(ssl).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(within(form).getByLabelText('Host'), { target: { value: '10.0.0.5' } });
    expect(ssl).toHaveAttribute('aria-checked', 'true');
  });

  it('shows the server error when the connection test fails', async () => {
    createConnection.mockRejectedValue(apiError(400, 'Connection failed: password authentication failed'));
    renderPage(<ConnectionPage />);
    fireEvent.click(await screen.findByRole('button', { name: /New Connection/ }));
    const form = screen.getByTestId('connection-form');
    for (const [label, value] of [['Connection Name', 'X'], ['Database Name', 'd'], ['Username', 'u'], ['Password', 'p']]) {
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
    }
    fireEvent.click(within(form).getByRole('button', { name: 'Connect & Extract Schema' }));
    expect(await screen.findByText('Connection failed: password authentication failed')).toBeInTheDocument();
  });

  it('edits in a modal; a blank password is left out so the server keeps it', async () => {
    updateConnection.mockResolvedValue(res({ connection: demo, privilege_warning: null }));
    renderPage(<ConnectionPage />);
    await screen.findByText('Sales Demo');
    toggleDetails('Sales Demo');
    fireEvent.click(within(cardFor('Sales Demo')).getByRole('button', { name: 'Edit' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('Password')).not.toBeRequired();
    expect(within(dialog).getByLabelText('Password')).toHaveAttribute('placeholder', 'Leave blank to keep the current password');
    fireEvent.change(within(dialog).getByLabelText('Connection Name'), { target: { value: 'Sales Demo v2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test & Save' }));

    await waitFor(() => expect(updateConnection).toHaveBeenCalledTimes(1));
    const [id, body] = updateConnection.mock.calls[0];
    expect(id).toBe('c-1');
    expect(body).toMatchObject({ connection_name: 'Sales Demo v2', host: 'localhost', port: 5433, ssl: false });
    expect(body).not.toHaveProperty('db_password');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('toast')).toHaveTextContent('Connection re-tested and saved');
  });

  it('deletes after confirmation', async () => {
    deleteConnection.mockResolvedValue(res({ message: 'Connection deleted' }));
    renderPage(<ConnectionPage />);
    await screen.findByText('Sales Demo');
    toggleDetails('Sales Demo');
    fireEvent.click(within(cardFor('Sales Demo')).getByRole('button', { name: 'Delete' }));
    expect(deleteConnection).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete connection' }));
    await waitFor(() => expect(deleteConnection).toHaveBeenCalledWith('c-1'));
    await waitFor(() => expect(screen.queryByText('Sales Demo')).not.toBeInTheDocument());
  });
});

describe('ConnectionPage — Editor / Viewer', () => {
  it('Editor: refresh shows "No changes" for an unchanged schema; no manage controls', async () => {
    signIn('editor');
    refreshSchema.mockResolvedValue(res({ changed: false, message: 'No changes', last_synced_at: new Date().toISOString(), schema_table_count: 4 }));
    renderPage(<ConnectionPage />);
    await screen.findByText('Sales Demo');
    expect(screen.queryByRole('button', { name: /New Connection/ })).not.toBeInTheDocument();
    toggleDetails('Sales Demo');
    expect(within(cardFor('Sales Demo')).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    fireEvent.click(within(cardFor('Sales Demo')).getByRole('button', { name: 'Refresh schema' }));
    expect(await screen.findByTestId('toast')).toHaveTextContent('No changes');
    expect(refreshSchema).toHaveBeenCalledWith('c-1');
  });

  it('Editor: a changed schema shows "Schema updated"', async () => {
    signIn('editor');
    refreshSchema.mockResolvedValue(res({ changed: true, message: 'Schema updated', last_synced_at: new Date().toISOString(), schema_table_count: 5 }));
    renderPage(<ConnectionPage />);
    await screen.findByText('Sales Demo');
    toggleDetails('Sales Demo');
    fireEvent.click(within(cardFor('Sales Demo')).getByRole('button', { name: 'Refresh schema' }));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Schema updated — 5 tables');
  });

  it('Viewer: read-only list with View schema only', async () => {
    signIn('viewer');
    renderPage(<ConnectionPage />);
    await screen.findByText('Sales Demo');
    const card = within(cardFor('Sales Demo'));
    expect(card.getByRole('link', { name: 'View schema' })).toBeInTheDocument();
    toggleDetails('Sales Demo');
    expect(card.getByText('Host and port')).toBeVisible();
    for (const name of ['Refresh schema', 'Edit', 'Delete']) {
      expect(card.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(card.queryByRole('link', { name: 'Ask AI' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Connection/ })).not.toBeInTheDocument();
  });
});

describe('SchemaPage', () => {
  const schema = {
    tables: [
      { name: 'customers', row_count: 500, columns: [
        { name: 'id', type: 'integer', nullable: false, is_primary_key: true, is_foreign_key: false },
        { name: 'region', type: 'text', nullable: true, is_primary_key: false, is_foreign_key: false },
      ] },
      { name: 'orders', row_count: 2000, columns: [
        { name: 'id', type: 'integer', nullable: false, is_primary_key: true, is_foreign_key: false },
        { name: 'customer_id', type: 'integer', nullable: true, is_primary_key: false, is_foreign_key: true,
          references_table: 'customers', references_column: 'id' },
      ] },
    ],
  };

  beforeEach(() => {
    getSchema.mockResolvedValue(res({ schema, last_synced_at: new Date().toISOString(), schema_hash: 'abc' }));
  });

  it('works for a Viewer: tables, row counts, PK/FK and references; no refresh or AI buttons', async () => {
    signIn('viewer');
    renderPage(<SchemaPage />, { route: '/schema/:id', path: '/schema/c-1' });
    expect(await screen.findByRole('heading', { name: 'Sales Demo' })).toBeInTheDocument();
    expect(getSchema).toHaveBeenCalledWith('c-1');
    expect(screen.getByText('~2,000 rows')).toBeInTheDocument();
    expect(screen.getByTestId('last-synced')).toHaveTextContent('last synced just now');
    expect(screen.queryByRole('button', { name: /Refresh schema/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Query with AI/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('orders'));
    expect(screen.getByText('→ customers.id')).toBeInTheDocument();
    expect(screen.getAllByText('PK').length).toBeGreaterThan(0);
    expect(screen.getByText('FK')).toBeInTheDocument();
  });

  it('Editor refreshes from the schema page and reloads when it changed', async () => {
    signIn('editor');
    refreshSchema.mockResolvedValue(res({ changed: true, message: 'Schema updated', last_synced_at: new Date().toISOString(), schema_table_count: 2 }));
    renderPage(<SchemaPage />, { route: '/schema/:id', path: '/schema/c-1' });
    fireEvent.click(await screen.findByRole('button', { name: /Refresh schema/ }));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Schema updated');
    expect(getSchema).toHaveBeenCalledTimes(2);
  });

  it('shows the 404 message for another workspace\'s connection', async () => {
    signIn('viewer');
    getSchema.mockRejectedValue(apiError(404, 'Connection not found'));
    renderPage(<SchemaPage />, { route: '/schema/:id', path: '/schema/other' });
    expect(await screen.findByText('Connection not found')).toBeInTheDocument();
  });
});
