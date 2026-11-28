import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import Modal from '../components/shared/Modal';
import Drawer from '../components/shared/Drawer';
import ChartView from '../components/charts/ChartView';

function DialogExample({ busy = false, drawer = false }) {
  const [open, setOpen] = useState(false);
  const Component = drawer ? Drawer : Modal;
  return <><button onClick={() => setOpen(true)}>Open example</button><button>Background action</button>
    {open && <Component title="Example dialog" busy={busy} onClose={() => setOpen(false)}>
      <label htmlFor="example-name">Name</label><input id="example-name" /><button>Last action</button>
    </Component>}</>;
}

describe('accessible shared interactions', () => {
  it('contains modal keyboard focus, prevents background focus and restores its trigger', () => {
    render(<DialogExample />);
    const trigger = screen.getByRole('button', { name: 'Open example' }); trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Example dialog' });
    expect(dialog).toContainElement(document.activeElement);
    const close = within(dialog).getByRole('button', { name: 'Close' });
    const last = within(dialog).getByRole('button', { name: 'Last action' });
    close.focus(); fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }); expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' }); expect(close).toHaveFocus();
    screen.getByRole('button', { name: 'Background action' }).focus(); expect(dialog).toContainElement(document.activeElement);
    fireEvent.keyDown(dialog, { key: 'Escape' }); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus(); expect(document.body.style.overflow).not.toBe('hidden');
  });

  it('keeps a busy confirmation open on Escape', () => {
    render(<DialogExample busy />); fireEvent.click(screen.getByRole('button', { name: 'Open example' }));
    const dialog = screen.getByRole('dialog'); fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(dialog).toBeInTheDocument(); expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDisabled();
  });

  it('applies focus containment and dismissal to drawers', () => {
    render(<DialogExample drawer />);
    const trigger = screen.getByRole('button', { name: 'Open example' }); trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Example dialog' });
    expect(dialog).toContainElement(document.activeElement);
    fireEvent.keyDown(dialog, { key: 'Escape' }); expect(trigger).toHaveFocus();
  });

  it('supports arrow/Home/End tab navigation without changing saved chart settings', () => {
    const onChartChange = vi.fn();
    render(<ChartView columns={[{ name: 'total', kind: 'number' }]} rows={[[42]]} onChartChange={onChartChange} />);
    const chart = screen.getByRole('tab', { name: 'Chart' }), data = screen.getByRole('tab', { name: 'Data' });
    chart.focus(); fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(data).toHaveFocus(); expect(data).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', data.id);
    expect(data.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel').id);
    fireEvent.keyDown(data, { key: 'Home' }); expect(chart).toHaveFocus();
    fireEvent.keyDown(chart, { key: 'End' }); expect(data).toHaveFocus();
    expect(onChartChange).not.toHaveBeenCalled();
  });
});
