import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import Notice from '../components/shared/Notice';
import Toast, { useToast } from '../components/shared/Toast';
import DismissibleAlert from '../components/shared/DismissibleAlert';

function Banner() {
  const [visible, setVisible] = useState(true);
  return visible && <Notice onClose={() => setVisible(false)}>Connected successfully</Notice>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('dismissible notifications', () => {
  it('keeps important alerts visible until the user closes them, then shows a new message', () => {
    const onClose = vi.fn();
    const view = render(<DismissibleAlert resetKey="connection-A" onClose={onClose}>Read-only warning A</DismissibleAlert>);
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByRole('alert')).toHaveTextContent('Read-only warning A');
    expect(screen.getByRole('alert').querySelector('.notice-countdown')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledOnce();
    view.rerender(<DismissibleAlert resetKey="connection-A">Read-only warning A</DismissibleAlert>);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    view.rerender(<DismissibleAlert resetKey="connection-B">Read-only warning B</DismissibleAlert>);
    expect(screen.getByRole('alert')).toHaveTextContent('Read-only warning B');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    view.rerender(<DismissibleAlert resetKey="connection-A">Read-only warning A</DismissibleAlert>);
    expect(screen.getByRole('alert')).toHaveTextContent('Read-only warning A');
  });

  it('shows a countdown and removes the banner when its time expires', () => {
    render(<Banner />);
    expect(screen.getByRole('status').querySelector('.notice-countdown')).toHaveStyle('--notice-duration: 6000ms');
    act(() => vi.advanceTimersByTime(5999));
    expect(screen.getByText('Connected successfully')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('can be closed immediately with its accessible cross button', () => {
    render(<Banner />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses on hover and resumes using the remaining time', () => {
    render(<Banner />);
    act(() => vi.advanceTimersByTime(2000));
    fireEvent.mouseEnter(screen.getByRole('status'));
    expect(screen.getByRole('status').querySelector('.notice-countdown')).toHaveStyle('animation-play-state: paused');
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText('Connected successfully')).toBeInTheDocument();
    fireEvent.mouseLeave(screen.getByRole('status'));
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.getByText('Connected successfully')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('keeps the timer paused while keyboard focus remains inside the notification', () => {
    render(<Banner />);
    const button = screen.getByRole('button', { name: 'Dismiss notification' });
    fireEvent.focus(button);
    fireEvent.mouseEnter(screen.getByRole('status'));
    fireEvent.mouseLeave(screen.getByRole('status'));
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByText('Connected successfully')).toBeInTheDocument();
    fireEvent.blur(button, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(6000));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('does not restart when a parent rerenders or leave a timer after unmounting', () => {
    const close = vi.fn();
    const { rerender, unmount } = render(<Notice onClose={close}>Notice</Notice>);
    act(() => vi.advanceTimersByTime(4000));
    const latestClose = vi.fn();
    rerender(<Notice onClose={latestClose}>Notice</Notice>);
    act(() => vi.advanceTimersByTime(2000));
    expect(latestClose).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the existing toast duration for its countdown and dismissal', () => {
    function ToastExample() {
      const [toast, show, close] = useToast(4000);
      return <><button onClick={() => show('Schema updated')}>Show</button><Toast toast={toast} onClose={close} /></>;
    }
    render(<ToastExample />);
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByTestId('toast').querySelector('.notice-countdown')).toHaveStyle('--notice-duration: 4000ms');
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });
});
