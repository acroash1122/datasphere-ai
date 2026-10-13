import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure } from '@testing-library/react';
import InsightsPage from '../pages/InsightsPage';
import InsightDetailPage from '../pages/InsightDetailPage';
import { renderPage, signIn, res, apiError } from './pages.helpers';

vi.mock('../services/connectionService', () => ({ getConnections: vi.fn() }));
vi.mock('../services/askService', () => ({ ask: vi.fn(), rerunQuery: vi.fn(), ASK_TIMEOUT_MS: 95_000 }));
vi.mock('../services/insightService', () => ({
  getInsights: vi.fn(), getInsight: vi.fn(), createInsight: vi.fn(), deleteInsight: vi.fn(),
}));
import { getConnections } from '../services/connectionService';
import { rerunQuery } from '../services/askService';
import { getInsights, getInsight, deleteInsight } from '../services/insightService';

vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 8_000 });

const TRACE = '33333333-3333-3333-3333-333333333333';
const byEditor = {
  id: 'i-1', title: 'Revenue by region', trace_id: TRACE, connection_id: 'c-1', question: 'revenue by region',
  chart_config: { type: 'pie', label: 0, value: 1 }, created_by: 'u-editor', created_by_name: 'Eli Editor',
  created_at: '2026-10-10T09:00:00Z',
};
const byAdmin = { ...byEditor, id: 'i-2', title: 'Monthly revenue 2025', question: 'monthly revenue in 2025',
  chart_config: { type: 'line', x: 0, y: [1] }, created_by: 'u-admin', created_by_name: 'Ayesha Admin' };

beforeEach(() => {
  getConnections.mockResolvedValue(res({ connections: [{ id: 'c-1', connection_name: 'Sales Demo' }] }));
  getInsights.mockResolvedValue(res({ insights: [byEditor, byAdmin] }));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

const card = title => screen.getByText(title).closest('[data-testid="insight-card"]');

describe('InsightsPage', () => {
  it('Viewer sees cards with title, question, author, date and no delete', async () => {
    signIn('viewer');
    renderPage(<InsightsPage />, { route: '/insights', path: '/insights' });
    expect(await screen.findByText('Revenue by region')).toBeInTheDocument();
    const c = within(card('Revenue by region'));
    expect(c.getByText('“revenue by region”')).toBeInTheDocument();
    expect(c.getByText('Eli Editor')).toBeInTheDocument();
    expect(c.getByText('on Sales Demo')).toBeInTheDocument();
    expect(c.getByText(/Pie/)).toBeInTheDocument();
    expect(c.getByRole('link', { name: 'Open Revenue by region' })).toHaveAttribute('href', '/insights/i-1');
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('Editor can delete only their own insights', async () => {
    signIn('editor');
    renderPage(<InsightsPage />, { route: '/insights', path: '/insights' });
    await screen.findByText('Revenue by region');
    expect(within(card('Revenue by region')).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(within(card('Monthly revenue 2025')).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('Admin can delete any insight after confirming', async () => {
    signIn('admin');
    deleteInsight.mockResolvedValue(res({ message: 'Insight deleted' }));
    renderPage(<InsightsPage />, { route: '/insights', path: '/insights' });
    await screen.findByText('Revenue by region');
    fireEvent.click(within(card('Revenue by region')).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete insight' }));
    await waitFor(() => expect(deleteInsight).toHaveBeenCalledWith('i-1'));
    await waitFor(() => expect(screen.queryByText('Revenue by region')).not.toBeInTheDocument());
    expect(screen.getByText('Monthly revenue 2025')).toBeInTheDocument();
  });

  it('shows a role-appropriate empty state', async () => {
    signIn('viewer');
    getInsights.mockResolvedValue(res({ insights: [] }));
    renderPage(<InsightsPage />, { route: '/insights', path: '/insights' });
    expect(await screen.findByText('No saved insights yet')).toBeInTheDocument();
    expect(screen.getByText(/When an Editor or Administrator pins a chart/)).toBeInTheDocument();
  });
});

describe('InsightDetailPage', () => {
  const rerun = {
    trace_id: '44444444-4444-4444-4444-444444444444', source_trace_id: TRACE,
    sql: 'SELECT c.region, SUM(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY 1 LIMIT 1000',
    result: {
      columns: [{ name: 'region', kind: 'text' }, { name: 'revenue', kind: 'number' }],
      rows: [['East', 390], ['North', 340], ['South', 150], ['West', 120]],
      rowCount: 4, truncated: false, durationMs: 18,
    },
  };

  it('Viewer opens an Editor\'s pin: re-runs by trace id and applies the saved chart, read-only', async () => {
    signIn('viewer');
    getInsight.mockResolvedValue(res({ insight: byEditor }));
    rerunQuery.mockResolvedValue(res(rerun));
    renderPage(<InsightDetailPage />, { route: '/insights/:id', path: '/insights/i-1' });

    const chart = await screen.findByTestId('chart-view');
    expect(getInsight).toHaveBeenCalledWith('i-1');
    expect(rerunQuery).toHaveBeenCalledWith(TRACE);
    expect(rerunQuery.mock.calls[0]).toHaveLength(1); // no SQL sent by the client
    // saved config is a pie, even though the recommender would pick a bar here
    expect(chart).toHaveAttribute('data-chart-type', 'pie');
    expect(screen.queryByLabelText('Chart type')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pin/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('last-run')).toHaveTextContent('Last run');
    expect(screen.getByTestId('insight-sql')).toHaveTextContent('SUM(o.total)');

    fireEvent.click(screen.getByRole('tab', { name: 'Data' }));
    expect(screen.getByText('East')).toBeInTheDocument();
  });

  it('Run again re-runs the same trace', async () => {
    signIn('viewer');
    getInsight.mockResolvedValue(res({ insight: byEditor }));
    rerunQuery.mockResolvedValue(res(rerun));
    renderPage(<InsightDetailPage />, { route: '/insights/:id', path: '/insights/i-1' });
    await screen.findByTestId('chart-view');
    fireEvent.click(screen.getByRole('button', { name: /Run again/ }));
    await waitFor(() => expect(rerunQuery).toHaveBeenCalledTimes(2));
    expect(rerunQuery).toHaveBeenLastCalledWith(TRACE);
  });

  it('shows the rerun error (e.g. schema changed)', async () => {
    signIn('viewer');
    getInsight.mockResolvedValue(res({ insight: byEditor }));
    rerunQuery.mockRejectedValue(apiError(409, 'Schema may have changed — refresh the schema'));
    renderPage(<InsightDetailPage />, { route: '/insights/:id', path: '/insights/i-1' });
    expect(await screen.findByText('Schema may have changed — refresh the schema')).toBeInTheDocument();
  });

  it('404s cleanly for an insight from another workspace', async () => {
    signIn('viewer');
    getInsight.mockRejectedValue(apiError(404, 'Insight not found'));
    renderPage(<InsightDetailPage />, { route: '/insights/:id', path: '/insights/zzz' });
    expect(await screen.findByText('Insight not found')).toBeInTheDocument();
    expect(rerunQuery).not.toHaveBeenCalled();
  });
});
