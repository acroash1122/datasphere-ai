import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import QuestionRecommendations from '../components/query/QuestionRecommendations';
import { getRecommendations } from '../services/recommendationService';
import { refreshSchema, updateConnection } from '../services/connectionService';
import api from '../services/api';
vi.mock('../services/recommendationService', () => ({ getRecommendations: vi.fn() }));

const response = (id, question = `How many records are in ${id}?`) => ({ data: {
  connection_id: id, recommendations: [{ id: `q-${id}`, question }],
} });
const props = { connectionId: 'A', sessionKey: 'user:workspace:editor', available: true, onChoose: vi.fn() };
beforeEach(() => { vi.clearAllMocks(); getRecommendations.mockImplementation(async id => response(id)); });
afterEach(() => vi.restoreAllMocks());

describe('connection-specific suggested questions', () => {
  it('loads active connection, chooses text and respects disabled input', async () => {
    const { rerender } = render(<QuestionRecommendations {...props} />);
    const button = await screen.findByRole('button', { name: 'How many records are in A?' });
    expect(getRecommendations).toHaveBeenCalledWith('A', expect.any(AbortSignal));
    fireEvent.click(button); expect(props.onChoose).toHaveBeenCalledWith('How many records are in A?');
    rerender(<QuestionRecommendations {...props} disabled />); expect(button).toBeDisabled();
  });

  it('immediately hides old questions while B loads and ignores late A', async () => {
    let finishA, finishB;
    getRecommendations.mockImplementation(id => new Promise(resolve => {
      if (id === 'A') finishA = resolve; else finishB = resolve;
    }));
    const { rerender } = render(<QuestionRecommendations {...props} />);
    expect(screen.getByText('Finding questions for this database...')).toBeInTheDocument();
    const signalA = getRecommendations.mock.calls[0][1];
    rerender(<QuestionRecommendations {...props} connectionId="B" />);
    expect(signalA.aborted).toBe(true);
    await act(async () => { finishB(response('B')); });
    expect(screen.getByText('How many records are in B?')).toBeInTheDocument();
    await act(async () => { finishA(response('A')); });
    expect(screen.queryByText('How many records are in A?')).not.toBeInTheDocument();
  });

  it('does not display a ready A result for B or a new session', async () => {
    const { rerender } = render(<QuestionRecommendations {...props} />);
    await screen.findByText('How many records are in A?');
    let finish;
    getRecommendations.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    rerender(<QuestionRecommendations {...props} connectionId="B" />);
    expect(screen.queryByText('How many records are in A?')).not.toBeInTheDocument();
    await act(async () => { finish(response('B')); });
    rerender(<QuestionRecommendations {...props} connectionId="B" sessionKey="different:tenant" />);
    expect(screen.queryByText('How many records are in B?')).not.toBeInTheDocument();
  });

  it('renders empty and unavailable states without fetching unavailable connections', async () => {
    getRecommendations.mockResolvedValue({ data: { connection_id: 'A', recommendations: [] } });
    const { rerender } = render(<QuestionRecommendations {...props} />);
    expect(await screen.findByText(/No suggestions available/)).toBeInTheDocument();
    rerender(<QuestionRecommendations {...props} available={false} />);
    expect(screen.getByText('Suggestions need an available connection.')).toBeInTheDocument();
    expect(getRecommendations).toHaveBeenCalledTimes(1);
  });

  it('renders a safe error and retries without a force-generation parameter', async () => {
    getRecommendations.mockRejectedValueOnce(new Error('private-details'));
    render(<QuestionRecommendations {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry suggestions' }));
    expect(await screen.findByText('How many records are in A?')).toBeInTheDocument();
    expect(getRecommendations).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('private-details')).not.toBeInTheDocument();
  });

  it.each([
    { error: "This is DataSphere's own system database and cannot be used as a data source." },
    { error: 'ignored', code: 'SYSTEM_DATABASE_NOT_ALLOWED', retryable: false },
  ])('explains protected system databases without offering a futile retry, then recovers for B', async data => {
    getRecommendations.mockRejectedValueOnce({ response: { status: 400, data } });
    const { rerender } = render(<QuestionRecommendations {...props} />);
    expect(await screen.findByText(/points to DataSphere's internal database/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry suggestions' })).not.toBeInTheDocument();
    rerender(<QuestionRecommendations {...props} connectionId="B" />);
    expect(screen.queryByText(/points to DataSphere's internal database/)).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'How many records are in B?' })).toBeInTheDocument();
  });

  it('ignores a late error from A and retries the current B only', async () => {
    let rejectA;
    getRecommendations.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectA = reject; }))
      .mockRejectedValueOnce(new Error('transient B failure'))
      .mockImplementation(async id => response(id));
    const { rerender } = render(<QuestionRecommendations {...props} />);
    rerender(<QuestionRecommendations {...props} connectionId="B" />);
    const retry = await screen.findByRole('button', { name: 'Retry suggestions' });
    await act(async () => { rejectA({ response: { status: 400, data: { code: 'SYSTEM_DATABASE_NOT_ALLOWED' } } }); });
    expect(screen.queryByText(/points to DataSphere's internal database/)).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText('How many records are in B?')).toBeInTheDocument();
    expect(getRecommendations.mock.calls.map(call => call[0])).toEqual(['A', 'B', 'B']);
  });

  it('drops an A error immediately on switching and restores A after B without leaking errors', async () => {
    getRecommendations.mockRejectedValueOnce(new Error('A failed'));
    const { rerender } = render(<QuestionRecommendations {...props} />);
    await screen.findByRole('button', { name: 'Retry suggestions' });
    rerender(<QuestionRecommendations {...props} connectionId="B" />);
    expect(screen.queryByRole('button', { name: 'Retry suggestions' })).not.toBeInTheDocument();
    await screen.findByText('How many records are in B?');
    rerender(<QuestionRecommendations {...props} />);
    expect(screen.queryByText('How many records are in B?')).not.toBeInTheDocument();
    await screen.findByText('How many records are in A?');
  });

  it('refreshes only the affected schema and rechecks metadata on focus', async () => {
    render(<QuestionRecommendations {...props} />);
    await screen.findByText('How many records are in A?');
    act(() => window.dispatchEvent(new CustomEvent('datasphere:schema-changed', { detail: { connectionId: 'B' } })));
    expect(getRecommendations).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new CustomEvent('datasphere:schema-changed', { detail: { connectionId: 'A' } })));
    await waitFor(() => expect(getRecommendations).toHaveBeenCalledTimes(2));
    await screen.findByText('How many records are in A?');
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(getRecommendations).toHaveBeenCalledTimes(3));
  });

  it('aborts on unmount and rejects a response for a different connection', async () => {
    getRecommendations.mockResolvedValueOnce(response('wrong'));
    const { unmount } = render(<QuestionRecommendations {...props} />);
    await screen.findByRole('button', { name: 'Retry suggestions' });
    const signal = getRecommendations.mock.calls[0][1]; unmount();
    expect(signal.aborted).toBe(true);
  });

  it('the real refresh service invalidates only changed schemas; connection edits also recheck', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { changed: false } })
      .mockResolvedValueOnce({ data: { changed: true } });
    const changed = vi.fn();
    window.addEventListener('datasphere:schema-changed', changed);
    try {
      await refreshSchema('A'); expect(changed).not.toHaveBeenCalled();
      const result = await refreshSchema('A'); expect(result.data.changed).toBe(true);
      expect(changed).toHaveBeenCalledTimes(1); expect(changed.mock.calls[0][0].detail).toEqual({ connectionId: 'A' });
      vi.spyOn(api, 'put').mockResolvedValueOnce({ data: { connection: {} } });
      await updateConnection('A', { connection_name: 'Updated' });
      expect(changed).toHaveBeenCalledTimes(2);
      expect(post).toHaveBeenCalledWith('/connections/A/refresh');
    } finally { window.removeEventListener('datasphere:schema-changed', changed); }
  });

  it('the real retrieval service uses the existing authenticated API client and abort/timeout options', async () => {
    const actual = await vi.importActual('../services/recommendationService');
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce(response('A'));
    const controller = new AbortController();
    await actual.getRecommendations('A', controller.signal);
    expect(get).toHaveBeenCalledWith('/connections/A/recommendations', { signal: controller.signal, timeout: 16000 });
  });

  it.each([null, {}, { connection_id: 'A', recommendations: 'bad' },
    { connection_id: 'A', recommendations: [null] }, { connection_id: 'A', recommendations: [{ id: 'broken', question: '' }] }])(
    'malformed success payload is shown as an error and can recover on Retry', async data => {
      getRecommendations.mockResolvedValueOnce({ data });
      render(<QuestionRecommendations {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Retry suggestions' }));
      expect(await screen.findByText('How many records are in A?')).toBeInTheDocument();
      expect(getRecommendations).toHaveBeenCalledTimes(2);
    },
  );
});
