import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure, act } from '@testing-library/react';
import ChatPage from '../pages/ChatPage';
import { renderPage, signIn, res } from './pages.helpers';

vi.mock('../services/connectionService', () => ({
  getConnections: vi.fn(), refreshSchema: vi.fn(),
}));
vi.mock('../services/askService', () => ({ ask: vi.fn(), rerunQuery: vi.fn(), ASK_TIMEOUT_MS: 95_000 }));
vi.mock('../services/insightService', () => ({
  getInsights: vi.fn(), getInsight: vi.fn(), createInsight: vi.fn(), deleteInsight: vi.fn(),
}));
import { getConnections, refreshSchema } from '../services/connectionService';
import { ask } from '../services/askService';
import { createInsight } from '../services/insightService';
import api from '../services/api';

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 8_000 });

const TRACE = '22222222-2222-2222-2222-222222222222';
const executed = {
  trace_id: TRACE, status: 'EXECUTED', question: 'revenue by region',
  intent: { intent: 'AGGREGATE', confidence: 0.92, target_table: 'orders' },
  plan: { tables: ['orders', 'customers'] },
  sql: 'SELECT c.region, SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY 1 LIMIT 1000',
  validation: { status: 'APPROVED', errors: [], trace: ['read-only check passed'] },
  attempts: [{ attempt: 1, sql: '...', status: 'APPROVED', errors: [] }],
  reasoning_trace: [], clarify_message: null, message: 'ok',
  result: {
    columns: [{ name: 'region', kind: 'text' }, { name: 'revenue', kind: 'number' }],
    rows: [['East', 390], ['North', 340], ['South', 150], ['West', 120]],
    rowCount: 4, truncated: false, durationMs: 41,
  },
};

const conns = [
  { id: 'c-1', connection_name: 'Sales Demo', privilege_warning: null },
  { id: 'c-2', connection_name: 'Other DB', privilege_warning: null },
];

beforeEach(() => {
  getConnections.mockResolvedValue(res({ connections: conns }));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

async function askQuestion(text) {
  const input = await screen.findByLabelText('Question');
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: text } });
  // async act: the mocked ask() resolves in a microtask and updates state
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask →' })); });
}

describe('ChatPage', () => {
  it('ask() posts with a 95 s client timeout and rerun sends no body', async () => {
    const actual = await vi.importActual('../services/askService');
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    await actual.ask({ question: 'q', connection_id: 'c-1' });
    expect(post).toHaveBeenCalledWith('/ask', { question: 'q', connection_id: 'c-1' }, { timeout: 95_000 });
    await actual.rerunQuery(TRACE);
    expect(post).toHaveBeenLastCalledWith(`/queries/${TRACE}/rerun`);
    post.mockRestore();
  });

  it('posts {question, connection_id} and renders the result card with a chart', async () => {
    signIn('editor');
    let finish;
    ask.mockImplementation(() => new Promise(r => { finish = () => r(res(executed)); }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });

    await askQuestion('revenue by region');
    expect(ask).toHaveBeenCalledWith({ question: 'revenue by region', connection_id: 'c-1' });
    expect(await screen.findByTestId('thinking')).toHaveTextContent('Running locally — CPU answers can take up to a minute');
    expect(screen.getByLabelText('Question')).toBeDisabled();

    await act(async () => { finish(); });
    const card = await screen.findByTestId('query-result');
    expect(card).toHaveAttribute('data-status', 'EXECUTED');
    expect(within(card).getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'bar');
    expect(screen.queryByTestId('thinking')).not.toBeInTheDocument();
  });

  it('pins the currently selected (overridden) chart with a title', async () => {
    signIn('editor');
    ask.mockResolvedValue(res(executed));
    createInsight.mockResolvedValue(res({ insight: { id: 'i-9', title: 'Regional split' } }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('revenue by region');
    await screen.findByTestId('chart-view');

    // Override bar → pie, then pin
    fireEvent.change(screen.getByLabelText('Chart type'), { target: { value: 'pie' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pin to insights' }));

    const dialog = await screen.findByRole('dialog', { name: 'Pin to Saved Insights' });
    const title = within(dialog).getByLabelText('Title');
    expect(title).toHaveValue('revenue by region');
    fireEvent.change(title, { target: { value: 'Regional split' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save insight' }));

    await waitFor(() => expect(createInsight).toHaveBeenCalledWith({
      title: 'Regional split', trace_id: TRACE, chart_config: { type: 'pie', label: 0, value: 1 },
    }));
    expect(await screen.findByRole('button', { name: 'Pinned' })).toBeDisabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('Saved to insights');
  });

  it('hides the pin button for a role without insights:pin', async () => {
    // The /chat route itself is guarded; this checks the page-level gate.
    signIn('viewer');
    ask.mockResolvedValue(res(executed));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('revenue by region');
    await screen.findByTestId('chart-view');
    expect(screen.queryByRole('button', { name: 'Pin to insights' })).not.toBeInTheDocument();
  });

  it('shows a timeout message when the client gives up after 95 s', async () => {
    signIn('admin');
    ask.mockRejectedValue(Object.assign(new Error('timeout of 95000ms exceeded'), { code: 'ECONNABORTED' }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('monthly revenue in 2025');
    expect(await screen.findByTestId('error')).toHaveTextContent('No answer after 95 s');
  });

  it('renders BLOCKED responses from the pipeline', async () => {
    signIn('editor');
    ask.mockResolvedValue(res({
      trace_id: TRACE, status: 'BLOCKED', question: 'delete all cancelled orders', sql: "DELETE FROM orders WHERE status = 'cancelled'",
      validation: { status: 'BLOCKED', errors: ['DELETE statements are not allowed'], trace: [] }, attempts: [],
    }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('delete all cancelled orders');
    expect(await screen.findByTestId('blocked')).toHaveTextContent('DELETE statements are not allowed');
  });

  it('offers "Refresh schema" on suggest_refresh and refreshes that connection', async () => {
    signIn('editor');
    ask.mockResolvedValue(res({
      trace_id: TRACE, status: 'EXEC_FAILED', message: 'Schema may have changed — refresh the schema', suggest_refresh: true,
    }));
    refreshSchema.mockResolvedValue(res({ changed: true, message: 'Schema updated' }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-2' });
    await askQuestion('revenue by region');
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh schema' }));
    await waitFor(() => expect(refreshSchema).toHaveBeenCalledWith('c-2'));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Schema updated');
  });

  it('pre-selects the only connection', async () => {
    signIn('editor');
    getConnections.mockResolvedValue(res({ connections: [conns[0]] }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat' });
    await waitFor(() => expect(screen.getByLabelText('Connection')).toHaveValue('c-1'));
    expect(screen.getByRole('button', { name: 'revenue by region' })).toBeInTheDocument();
  });
});
