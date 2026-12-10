import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import ResultsGrid from '../components/results/ResultsGrid';
import ChartView from '../components/charts/ChartView';
import ValidationPanel from '../components/query/ValidationPanel';
import QueryResultCard from '../components/query/QueryResultCard';

const col = (name, kind) => ({ name, kind });
const regionCols = [col('region', 'text'), col('revenue', 'number')];
const regionRows = [['East', 390], ['North', 340], ['South', 150], ['West', 120]];

// 1,000-row result, the server cap
const bigCols = [col('id', 'number'), col('name', 'text')];
const bigRows = Array.from({ length: 1000 }, (_, i) => [i + 1, `customer ${i + 1}`]);

describe('ResultsGrid', () => {
  it('paginates a 1,000-row result at 50 rows a page', () => {
    render(<ResultsGrid columns={bigCols} rows={bigRows} rowCount={1000} durationMs={41} truncated />);

    expect(screen.getByTestId('row-count')).toHaveTextContent('1,000 rows');
    expect(screen.getByText('· 41 ms')).toBeInTheDocument();
    expect(screen.getByText('Truncated at 1,000 rows')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(51); // header + 50
    expect(screen.getByText('Page 1 of 20')).toBeInTheDocument();
    expect(screen.getByText('customer 50')).toBeInTheDocument();
    expect(screen.queryByText('customer 51')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 20')).toBeInTheDocument();
    expect(screen.getByTestId('page-range')).toHaveTextContent('Showing 51–100 of 1,000');
    expect(screen.getByText('customer 51')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  });

  it('formats numbers, dates and nulls', () => {
    render(<ResultsGrid columns={[col('day', 'date'), col('total', 'number'), col('note', 'text')]}
      rows={[['2025-01-31', 1234567.5, null]]} />);
    expect(screen.getByText('2025-01-31')).toBeInTheDocument();
    expect(screen.getByText('1,234,567.5')).toBeInTheDocument();
    expect(screen.getByText('null')).toBeInTheDocument();
    expect(screen.queryByText('Page 1 of 1')).not.toBeInTheDocument();
  });

  it('exports the full result as CSV', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ResultsGrid columns={bigCols} rows={bigRows} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });
});

describe('ChartView', () => {
  it('recommends a bar chart and shows the auto-generated summary', () => {
    render(<ChartView columns={regionCols} rows={regionRows} question="revenue by region" />);
    expect(screen.getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'bar');
    const insights = screen.getByTestId('insights');
    expect(within(insights).getByText('Auto-generated summary')).toBeInTheDocument();
    expect(within(insights).getByText('East leads with 39% of total revenue, ahead of North (34%).')).toBeInTheDocument();
  });

  it('disables incompatible chart types and allows a manual override', () => {
    const onChartChange = vi.fn();
    render(<ChartView columns={regionCols} rows={regionRows} onChartChange={onChartChange} />);
    const picker = screen.getByLabelText('Chart type');
    expect(within(picker).getByRole('option', { name: /Line chart/ })).toBeDisabled();
    expect(within(picker).getByRole('option', { name: /KPI cards/ })).toBeDisabled();
    expect(within(picker).getByRole('option', { name: 'Pie chart' })).toBeEnabled();

    fireEvent.change(picker, { target: { value: 'pie' } });
    expect(screen.getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
    expect(onChartChange).toHaveBeenCalledWith({ type: 'pie', label: 0, value: 1 });
  });

  it('renders KPI cards for a single-row result', () => {
    render(<ChartView columns={[col('total_revenue', 'number')]} rows={[[98765.4]]} />);
    expect(screen.getByTestId('kpi-value')).toHaveTextContent('98,765.4');
    expect(screen.getByText('Total revenue is 98,765.4.')).toBeInTheDocument();
  });

  it('switches to the Data tab with the results grid', () => {
    render(<ChartView columns={regionCols} rows={regionRows} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Data' }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('East')).toBeInTheDocument();
    expect(screen.queryByTestId('insights')).not.toBeInTheDocument();
  });

  it('shows the pin button only when onPin is given and passes the chart config', async () => {
    const onPin = vi.fn().mockResolvedValue({});
    const { rerender } = render(<ChartView columns={regionCols} rows={regionRows} />);
    expect(screen.queryByRole('button', { name: 'Pin to insights' })).not.toBeInTheDocument();

    rerender(<ChartView columns={regionCols} rows={regionRows} onPin={onPin} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pin to insights' }));
    expect(onPin).toHaveBeenCalledWith({ type: 'bar', x: 0, y: [1] });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pinned' })).toBeDisabled());
  });

  it('hides the picker and pin button in readOnly mode and honours a saved config', () => {
    render(<ChartView columns={regionCols} rows={regionRows} readOnly onPin={() => {}}
      initialChart={{ type: 'pie', label: 0, value: 1 }} />);
    expect(screen.getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'pie');
    expect(screen.queryByLabelText('Chart type')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pin/ })).not.toBeInTheDocument();
  });
});

describe('ValidationPanel', () => {
  it('shows the verdict, attempts and linked tables', () => {
    render(<ValidationPanel
      validation={{ status: 'APPROVED', errors: [], trace: ['read-only check passed', 'columns exist'] }}
      attempts={[
        { attempt: 1, sql: 'SELECT totl FROM orders', status: 'FIXABLE', errors: ['unknown column totl'] },
        { attempt: 2, sql: 'SELECT total FROM orders', status: 'APPROVED', errors: [] },
      ]}
      intent={{ intent: 'TREND', confidence: 0.9, target_table: 'orders' }}
      plan={{ tables: ['orders', 'customers'] }}
      reasoningTrace={['linked revenue → orders.total']} />);
    expect(screen.getAllByTestId('validation-status')[0]).toHaveTextContent('APPROVED');
    expect(screen.getAllByTestId('attempt')).toHaveLength(2);
    expect(screen.getByText('unknown column totl')).toBeInTheDocument();
    expect(screen.getByText('90%')).toBeInTheDocument();
    expect(screen.getByText('customers')).toBeInTheDocument();
    expect(screen.getByText(/Self-corrected in/)).toBeInTheDocument();
  });
});

describe('QueryResultCard', () => {
  it.each([
    ['CLARIFY', 'clarify'], ['BLOCKED', 'blocked'], ['ERROR', 'error'],
  ])('lets the user dismiss a %s banner while keeping the trace and response status', (status, testId) => {
    const response = { status, trace_id: 'dismiss-test-trace', message: 'Check this question' };
    const { rerender } = render(<QueryResultCard response={response} />);
    fireEvent.click(within(screen.getByTestId(testId)).getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
    expect(screen.getByTestId('query-result')).toHaveAttribute('data-status', status);
    expect(screen.getByText('trace dismiss-test-trace')).toBeInTheDocument();
    rerender(<QueryResultCard response={{ ...response, trace_id: 'new-question-trace' }} />);
    expect(screen.getByTestId(testId)).toBeInTheDocument();
  });

  const executed = {
    trace_id: '11111111-1111-1111-1111-111111111111',
    status: 'EXECUTED',
    question: 'monthly revenue in 2025',
    intent: { intent: 'TREND', confidence: 0.9, target_table: 'orders' },
    plan: { tables: ['orders'] },
    sql: "SELECT date_trunc('month', order_date) AS month, SUM(total) AS revenue FROM orders GROUP BY 1 LIMIT 1000",
    validation: { status: 'APPROVED', errors: [], trace: ['read-only check passed'] },
    attempts: [{ attempt: 1, sql: 'SELECT 1', status: 'APPROVED', errors: [] }],
    reasoning_trace: [],
    result: {
      columns: [col('month', 'date'), col('revenue', 'number')],
      rows: [['2025-01-01', 100], ['2025-02-01', 150]],
      rowCount: 2, truncated: false, durationMs: 12,
    },
  };

  it('renders SQL, validation and a line chart for EXECUTED', async () => {
    const onPin = vi.fn();
    render(<QueryResultCard response={executed} onPin={onPin} />);
    expect(screen.getByTestId('sql')).toHaveTextContent('SUM(total)');
    expect(screen.getByTestId('validation-panel')).toBeInTheDocument();
    expect(screen.getByTestId('chart-view')).toHaveAttribute('data-chart-type', 'line');
    expect(screen.getByText('Revenue rose 50% over the period.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pin to insights' }));
    expect(onPin).toHaveBeenCalledWith({ type: 'line', x: 0, y: [1] }, executed);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pinned' })).toBeInTheDocument());
  });

  it('renders the clarification prompt for CLARIFY', () => {
    render(<QueryResultCard response={{ status: 'CLARIFY', clarify_message: 'Which revenue do you mean?' }} />);
    expect(screen.getByTestId('clarify')).toHaveTextContent('Which revenue do you mean?');
  });

  it('renders "Blocked for safety" with the reason for BLOCKED', () => {
    render(<QueryResultCard response={{
      status: 'BLOCKED', sql: 'DROP TABLE orders',
      validation: { status: 'BLOCKED', errors: ['DROP statements are not allowed'], trace: [] },
    }} />);
    const blocked = screen.getByTestId('blocked');
    expect(blocked).toHaveTextContent('Blocked for safety');
    expect(blocked).toHaveTextContent('DROP statements are not allowed');
    expect(screen.queryByTestId('chart-view')).not.toBeInTheDocument();
  });

  it('offers a schema refresh when the backend suggests it', async () => {
    const onRefreshSchema = vi.fn().mockResolvedValue({});
    const failed = { status: 'EXEC_FAILED', message: 'Schema may have changed — refresh the schema', suggest_refresh: true };
    render(<QueryResultCard response={failed} onRefreshSchema={onRefreshSchema} />);
    expect(screen.getByTestId('error')).toHaveTextContent('Schema may have changed');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh schema' }));
    expect(onRefreshSchema).toHaveBeenCalledWith(failed);
    await waitFor(() => expect(screen.getByRole('button', { name: /Schema refreshed/ })).toBeInTheDocument());
  });

  it('falls back to `error` when a failure body has no `message`', () => {
    render(<QueryResultCard response={{ status: 'ERROR', error: 'AI pipeline unavailable. Try again shortly.' }} />);
    expect(screen.getByTestId('error')).toHaveTextContent('AI pipeline unavailable. Try again shortly.');
    expect(screen.getByTestId('error')).not.toHaveTextContent('An error occurred.');
  });

  it('shows no refresh button without suggest_refresh', () => {
    render(<QueryResultCard response={{ status: 'ERROR', message: 'AI service unavailable' }} onRefreshSchema={() => {}} />);
    expect(screen.getByTestId('error')).toHaveTextContent('AI service unavailable');
    expect(screen.queryByRole('button', { name: 'Refresh schema' })).not.toBeInTheDocument();
  });
});
