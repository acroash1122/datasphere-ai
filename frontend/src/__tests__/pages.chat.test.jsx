import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within, configure, act } from '@testing-library/react';
import ChatPage from '../pages/ChatPage';
import { renderPage, signIn, res, apiError } from './pages.helpers';
import { Link } from 'react-router-dom';

vi.mock('../services/connectionService', () => ({
  getConnections: vi.fn(), refreshSchema: vi.fn(),
}));
vi.mock('../services/askService', () => ({ ask: vi.fn(), rerunQuery: vi.fn(), ASK_TIMEOUT_MS: 220_000 }));
vi.mock('../services/modelService', () => ({ getModelStatus: vi.fn() }));
vi.mock('../services/recommendationService', () => ({ getRecommendations: vi.fn() }));
vi.mock('../services/conversationService', () => ({
  getConversations: vi.fn(), createConversation: vi.fn(), getConversation: vi.fn(), renameConversation: vi.fn(), deleteConversation: vi.fn(), saveTurnChart: vi.fn(),
}));
vi.mock('../services/insightService', () => ({
  getInsights: vi.fn(), getInsight: vi.fn(), createInsight: vi.fn(), deleteInsight: vi.fn(),
}));
import { getConnections, refreshSchema } from '../services/connectionService';
import { ask } from '../services/askService';
import { getModelStatus } from '../services/modelService';
import { getRecommendations } from '../services/recommendationService';
import { createInsight } from '../services/insightService';
import api from '../services/api';
import { getConversations, createConversation, getConversation, saveTurnChart, renameConversation, deleteConversation } from '../services/conversationService';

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
  getRecommendations.mockImplementation(async id => res({ connection_id: id, recommendations: [{ id: 'q1', question: 'How many records are in instruments?' }] }));
  getModelStatus.mockResolvedValue(res({ state: 'ready', model_loaded: true, device: 'cpu' }));
  getConnections.mockResolvedValue(res({ connections: conns }));
  getConversations.mockResolvedValue(res({ conversations: [], total: 0 }));
  createConversation.mockResolvedValue(res({ conversation: { id: 'chat-1', connection_id: 'c-1', database_type: 'postgresql', title: 'New conversation' } }));
  getConversation.mockResolvedValue(res({ conversation: { id: 'chat-1', connection_id: 'c-1', database_type: 'postgresql' }, turns: [], total: 0, connection_available: true, pending: null }));
  saveTurnChart.mockResolvedValue(res({}));
});
afterEach(() => { localStorage.clear(); vi.clearAllMocks(); });

async function askQuestion(text) {
  const input = await screen.findByLabelText('Question');
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: text } });
  // async act: the mocked ask() resolves in a microtask and updates state
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })); });
}

describe('ChatPage', () => {
  it.each(['postgresql', 'mongodb'])('dismisses the %s permission warning without changing the connection or Ask state', async dbType => {
    signIn('editor');
    getConnections.mockResolvedValue(res({ connections: conns.map(c => ({ ...c, db_type: dbType, privilege_warning: 'Role can modify data' })) }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    const warningText = dbType === 'mongodb'
      ? 'MongoDB account permissions are unverified. Use a read-only account.'
      : "This connection's user can modify data. Queries still run in a read-only transaction.";
    const warning = (await screen.findByText(warningText)).closest('[role="alert"]');
    await waitFor(() => expect(screen.getByLabelText('Question')).toBeEnabled());
    fireEvent.click(within(warning).getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText(warningText)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Connection')).toHaveValue('c-1');
    expect(screen.getByLabelText('Question')).toBeEnabled();
    expect(ask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'c-2' } });
    expect(await screen.findByText(warningText)).toBeInTheDocument();
  });

  it('keeps the active connection and recommendations in sync with same-page URL navigation', async () => {
    signIn('editor');
    getRecommendations.mockImplementation(async id => res({ connection_id: id,
      recommendations: [{ id, question: `Question for ${id}` }] }));
    renderPage(<><ChatPage /><Link to="/chat?connection=c-2">Open database B</Link></>,
      { route: '/chat', path: '/chat?connection=c-1' });
    await screen.findByRole('button', { name: 'Question for c-1' });
    fireEvent.click(screen.getByRole('link', { name: 'Open database B' }));
    await waitFor(() => expect(screen.getByLabelText('Connection')).toHaveValue('c-2'));
    expect(await screen.findByRole('button', { name: 'Question for c-2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Question for c-1' })).not.toBeInTheDocument();
    expect(getRecommendations).toHaveBeenLastCalledWith('c-2', expect.any(AbortSignal));
  });

  it('does not submit an old connection question after URL navigation during conversation creation', async () => {
    signIn('editor');
    let finish;
    createConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderPage(<><ChatPage /><Link to="/chat?connection=c-2">Open database B</Link></>,
      { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('Count records');
    fireEvent.click(screen.getByRole('link', { name: 'Open database B' }));
    await waitFor(() => expect(screen.getByLabelText('Connection')).toHaveValue('c-2'));
    await act(async () => finish(res({ conversation: { id: 'old-A', connection_id: 'c-1' } })));
    expect(ask).not.toHaveBeenCalled();
    expect(screen.queryByTestId('thinking')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Connection')).toHaveValue('c-2');
  });

  it('switches A to B to A through the picker and loads B directly after a reload', async () => {
    signIn('editor');
    getRecommendations.mockImplementation(async id => res({ connection_id: id,
      recommendations: [{ id, question: `Question for ${id}` }] }));
    const view = renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await screen.findByRole('button', { name: 'Question for c-1' });
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'c-2' } });
    await screen.findByRole('button', { name: 'Question for c-2' });
    expect(screen.getByTestId('location')).toHaveTextContent('/chat?connection=c-2');
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'c-1' } });
    await screen.findByRole('button', { name: 'Question for c-1' });
    expect(getRecommendations.mock.calls.map(call => call[0])).toEqual(['c-1', 'c-2', 'c-1']);
    view.unmount();
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-2' });
    await screen.findByRole('button', { name: 'Question for c-2' });
    expect(screen.getByLabelText('Connection')).toHaveValue('c-2');
  });

  it('waits for connection discovery and uses the newest URL rather than the initial connection', async () => {
    signIn('editor');
    let finish;
    getConnections.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    getRecommendations.mockImplementation(async id => res({ connection_id: id,
      recommendations: [{ id, question: `Question for ${id}` }] }));
    renderPage(<><ChatPage /><Link to="/chat?connection=c-2">Open database B</Link></>,
      { route: '/chat', path: '/chat?connection=c-1' });
    fireEvent.click(screen.getByRole('link', { name: 'Open database B' }));
    expect(getRecommendations).not.toHaveBeenCalled();
    await act(async () => finish(res({ connections: conns })));
    await screen.findByRole('button', { name: 'Question for c-2' });
    expect(getRecommendations.mock.calls.map(call => call[0])).toEqual(['c-2']);
  });
  it('suggestion fills the editable composer without submitting; Ask uses the existing flow', async () => {
    signIn('editor');
    getRecommendations.mockResolvedValue(res({ connection_id: 'c-1', recommendations: [{ id: 'q1', question: 'How many records are in instruments?' }] }));
    ask.mockResolvedValue(res(executed));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    const button = await screen.findByRole('button', { name: 'How many records are in instruments?' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const input = screen.getByLabelText('Question');
    expect(input).toHaveValue('How many records are in instruments?');
    expect(input).toHaveFocus();
    expect(ask).not.toHaveBeenCalled(); expect(createConversation).not.toHaveBeenCalled();
    await askQuestion('How many instruments?');
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ question: 'How many instruments?', connection_id: 'c-1' }));
    await screen.findByTestId('query-result');
    expect(screen.queryByRole('region', { name: 'Suggested questions' })).not.toBeInTheDocument();
  });
  it('ask() posts with a 220 s client timeout (> 180 s AI + 30 s exec) and rerun sends no body', async () => {
    const actual = await vi.importActual('../services/askService');
    expect(actual.ASK_TIMEOUT_MS).toBe(220_000);
    expect(actual.ASK_TIMEOUT_MS).toBeGreaterThan(180_000 + 30_000 + 5000);
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} });
    await actual.ask({ question: 'q', connection_id: 'c-1' });
    expect(post).toHaveBeenCalledWith('/ask', { question: 'q', connection_id: 'c-1' }, { timeout: 220_000 });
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
    expect(ask).toHaveBeenCalledWith({ question: 'revenue by region', connection_id: 'c-1', conversation_id: 'chat-1', client_request_id: expect.any(String) });
    expect(await screen.findByTestId('thinking')).toHaveTextContent('Preparing your answer');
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

  it('shows a timeout message when the client gives up after 220 s', async () => {
    signIn('admin');
    ask.mockRejectedValue(Object.assign(new Error('timeout of 220000ms exceeded'), { code: 'ECONNABORTED' }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('monthly revenue in 2025');
    expect(await screen.findByTestId('error')).toHaveTextContent('No answer after 220 s');
  });

  it('a 502 { error, status, trace_id } without `message` shows the server\'s error text', async () => {
    signIn('editor');
    const err = apiError(502, 'AI pipeline unavailable. Try again shortly.');
    err.response.data = { ...err.response.data, status: 'ERROR', trace_id: TRACE };
    ask.mockRejectedValue(err);
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('revenue by region');
    const card = await screen.findByTestId('error');
    expect(card).toHaveTextContent('AI pipeline unavailable. Try again shortly.');
    expect(card).not.toHaveTextContent('An error occurred.');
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
    expect(await screen.findByRole('button', { name: 'How many records are in instruments?' })).toBeInTheDocument();
    expect(getRecommendations).toHaveBeenCalledWith('c-1', expect.any(AbortSignal));
  });

  it('blocks asking while the model loads and automatically enables it when ready', async () => {
    signIn('editor');
    getModelStatus.mockResolvedValueOnce(res({ state: 'loading', model_loaded: false, message: 'The AI model is loading.' }))
      .mockResolvedValue(res({ state: 'ready', model_loaded: true, device: 'cpu' }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
      await waitFor(() => expect(screen.getByTestId('model-readiness')).toHaveTextContent('loading'));
      expect(screen.getByLabelText('Question')).toBeDisabled();
      const suggestion = await screen.findByRole('button', { name: 'How many records are in instruments?' });
      expect(suggestion).toBeDisabled();
      fireEvent.click(suggestion);
      expect(ask).not.toHaveBeenCalled();
      expect(createConversation).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(5000); });
      await waitFor(() => expect(screen.getByLabelText('Question')).toBeEnabled());
      expect(screen.getByTestId('model-readiness')).toHaveTextContent('AI model ready');
    } finally { vi.useRealTimers(); }
  });

  it('keeps asking disabled when readiness cannot be checked', async () => {
    signIn('editor');
    getModelStatus.mockRejectedValue(new Error('offline'));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await waitFor(() => expect(screen.getByTestId('model-readiness')).toHaveTextContent('Could not check AI readiness'));
    expect(screen.getByLabelText('Question')).toBeDisabled();
    expect(ask).not.toHaveBeenCalled();
  });

  const historical = (overrides = {}) => ({
    id: 'turn-1', question: executed.question, state: 'COMPLETE', chart_config: { type: 'pie', label: 0, value: 1 },
    response: {
      version: 1, status: 'EXECUTED', question: executed.question, message: 'Saved answer',
      query: { language: 'sql', value: executed.sql }, analysis: { validation: executed.validation, attempts: executed.attempts },
      trace: { trace_id: TRACE }, execution: { database_type: 'postgresql', completed_at: '2026-10-17T00:00:00Z' },
      result: { kind: 'table', columns: executed.result.columns, rows: executed.result.rows, row_count: 4, duration_ms: 41, snapshot_truncated: false },
    }, ...overrides,
  });
  const storedConversation = turns => ({ conversation: { id: 'chat-1', title: 'Regional analysis', connection_id: 'c-1', database_type: 'postgresql' },
    turns, total: turns.length, pending: null, connection_available: true });

  it('restores stored results and chart overrides after remount without asking or rerunning', async () => {
    signIn('editor');
    getConversation.mockResolvedValue(res(storedConversation([historical()])));
    const page = renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    expect(await screen.findByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
    expect(screen.getByTestId('sql')).toHaveTextContent(executed.sql);
    page.unmount();
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    expect(await screen.findByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
    expect(ask).not.toHaveBeenCalled();
    expect(getConversation).toHaveBeenCalledTimes(2);
  });

  it('keeps saved analytics readable while the model is loading', async () => {
    signIn('editor');
    getModelStatus.mockResolvedValue(res({ state: 'loading', model_loaded: false, message: 'The AI model is loading.' }));
    getConversation.mockResolvedValue(res(storedConversation([historical()])));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    expect(await screen.findByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
    expect(screen.getByLabelText('Question')).toBeDisabled();
    expect(ask).not.toHaveBeenCalled();
  });

  it('persists chart changes against the restored turn', async () => {
    signIn('editor');
    getConversation.mockResolvedValue(res(storedConversation([historical()])));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    fireEvent.change(await screen.findByLabelText('Chart type'), { target: { value: 'bar' } });
    await waitFor(() => expect(saveTurnChart).toHaveBeenCalledWith('chat-1', 'turn-1', { type: 'bar', x: 0, y: [1] }));
  });

  it('restores document-shaped native queries without forcing SQL or tabular charts', async () => {
    signIn('editor');
    const turn = historical();
    turn.response.query = { language: 'mongodb', value: { collection: 'sales', pipeline: [{ $match: { active: true } }] } };
    turn.response.result = { kind: 'documents', documents: [{ customer: { name: 'Ayesha' }, total: 23 }], row_count: 1 };
    getConversation.mockResolvedValue(res(storedConversation([turn])));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    expect(await screen.findByTestId('document-results')).toHaveTextContent('Ayesha');
    expect(screen.getByTestId('native-query')).toHaveTextContent('$match');
    expect(screen.queryByTestId('sql')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-view')).not.toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
  });

  it('keeps deleted-connection history readable and disables new questions', async () => {
    signIn('editor');
    getConversation.mockResolvedValue(res({ ...storedConversation([historical()]), connection_available: false }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    await screen.findByTestId('chart-view');
    expect(screen.getByText(/original connection is unavailable/)).toBeInTheDocument();
    expect(screen.getByLabelText('Question')).toBeDisabled();
    expect(ask).not.toHaveBeenCalled();
  });

  it('shows a history load error and does not turn an unauthorized ID into a new chat', async () => {
    signIn('editor');
    getConversation.mockRejectedValue(apiError(404, 'Conversation not found'));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=foreign-chat' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Conversation not found');
    expect(screen.getByLabelText('Question')).toBeDisabled();
    expect(createConversation).not.toHaveBeenCalled();
  });

  it('renames and deletes from the sidebar without executing queries', async () => {
    signIn('editor');
    getConversations.mockResolvedValue(res({ conversations: [{ id: 'chat-1', title: 'Regional analysis', database_type: 'postgresql' }], total: 1 }));
    renameConversation.mockResolvedValue(res({}));
    deleteConversation.mockResolvedValue(res({}));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat' });
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Regional analysis' }));
    fireEvent.change(screen.getByLabelText('Conversation title'), { target: { value: 'Revenue history' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save title' }));
    await waitFor(() => expect(renameConversation).toHaveBeenCalledWith('chat-1', 'Revenue history'));
    await waitFor(() => expect(screen.queryByLabelText('Conversation title')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Delete Regional analysis' }));
    expect(deleteConversation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith('chat-1'));
    expect(ask).not.toHaveBeenCalled();
  });

  it('shows interrupted and bounded-snapshot responses honestly', async () => {
    signIn('editor');
    const turn = historical();
    turn.response.result.snapshot_truncated = true;
    getConversation.mockResolvedValue(res(storedConversation([turn, historical({ id: 'interrupted', state: 'INTERRUPTED', response: null })])));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
    expect(await screen.findByText(/snapshot contains only part/)).toBeInTheDocument();
    expect(screen.getByTestId('error')).toHaveTextContent('interrupted');
    expect(ask).not.toHaveBeenCalled();
  });

  it('polls an existing pending turn to completion without submitting another question', async () => {
    signIn('editor');
    const pendingTurn = historical({ state: 'PENDING', response: null });
    getConversation.mockResolvedValueOnce(res({ ...storedConversation([pendingTurn]), pending: { id: 'turn-1', created_at: new Date().toISOString() } }))
      .mockResolvedValue(res(storedConversation([historical()])));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      renderPage(<ChatPage />, { route: '/chat', path: '/chat?conversation=chat-1' });
      await screen.findByTestId('thinking');
      expect(screen.getByLabelText('Question')).toBeDisabled();
      await act(async () => { vi.advanceTimersByTime(3000); });
      expect(await screen.findByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
      expect(screen.queryByTestId('thinking')).not.toBeInTheDocument();
      expect(ask).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('does not append a late answer to another conversation', async () => {
    signIn('editor');
    getConversations.mockResolvedValue(res({ conversations: [{ id: 'chat-2', title: 'Other analysis', database_type: 'postgresql' }], total: 1 }));
    getConversation.mockResolvedValue(res({ ...storedConversation([]), conversation: { id: 'chat-2', title: 'Other analysis', connection_id: 'c-2', database_type: 'postgresql' } }));
    let finish;
    ask.mockImplementation(() => new Promise(resolve => { finish = () => resolve(res(executed)); }));
    renderPage(<ChatPage />, { route: '/chat', path: '/chat?connection=c-1' });
    await askQuestion('revenue by region');
    fireEvent.click(screen.getByRole('button', { name: 'Other analysis' }));
    await waitFor(() => expect(screen.getByLabelText('Connection')).toHaveValue('c-2'));
    await act(async () => { finish(); });
    expect(screen.queryByTestId('query-result')).not.toBeInTheDocument();
  });
});
