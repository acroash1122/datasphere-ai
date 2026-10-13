import { describe, it, expect } from 'vitest';
import { buildInsights, toNumber, formatNumber, compactNumber, formatDate } from '../lib/insights';

const col = (name, kind) => ({ name, kind });
const regionCols = [col('region', 'text'), col('revenue', 'number')];
const lineCols = [col('month', 'date'), col('revenue', 'number')];

describe('buildInsights — bar / pie', () => {
  const rows = [['North', 340], ['East', 390], ['South', 150], ['West', 120]];

  it('names the leader, its share and the runner-up (plan tested output)', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, rows);
    expect(out[0]).toBe('East leads with 39% of total revenue, ahead of North (34%).');
    expect(out[1]).toBe('West is lowest at 120.');
  });

  it('works the same for pie configs', () => {
    const out = buildInsights({ type: 'pie', label: 0, value: 1 }, regionCols, rows);
    expect(out[0]).toBe('East leads with 39% of total revenue, ahead of North (34%).');
  });

  it('handles numbers that arrive as strings', () => {
    const asStrings = rows.map(([r, v]) => [r, String(v)]);
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, asStrings);
    expect(out[0]).toBe('East leads with 39% of total revenue, ahead of North (34%).');
  });

  it('does not say "total total" for a column already named total', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, [col('region', 'text'), col('total_revenue', 'number')], rows);
    expect(out[0]).toBe('East leads with 39% of total revenue, ahead of North (34%).');
  });

  it('handles a zero total without dividing by zero', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, [['A', 0], ['B', 0], ['C', 0]]);
    expect(out).toEqual(['Every revenue value is zero.']);
  });

  it('compares values instead of shares when negatives are present', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, [col('store', 'text'), col('profit', 'number')],
      [['A', 2500], ['B', -400], ['C', 100]]);
    expect(out[0]).toBe('A is highest at 2.5k, ahead of C (100).');
    expect(out[1]).toBe('B is lowest at -400.');
  });

  it('handles a single row', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, [['East', 1500000]]);
    expect(out).toEqual(['East has revenue of 1.5M.']);
  });

  it('omits the lowest line for two items', () => {
    const out = buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, [['A', 3], ['B', 1]]);
    expect(out).toEqual(['A leads with 75% of total revenue, ahead of B (25%).']);
  });
});

describe('buildInsights — line', () => {
  it('reports the rise over the period (plan tested output) and the peak', () => {
    const rows = [['2025-03-01', 150], ['2025-01-01', 100], ['2025-02-01', 180]];
    const out = buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, rows);
    expect(out[0]).toBe('Revenue rose 50% over the period.');
    expect(out[1]).toBe('The peak was 180 on 2025-02-01.');
    expect(out).toHaveLength(2);
  });

  it('reports a fall', () => {
    const out = buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, [['2025-01-01', 200], ['2025-02-01', 150]]);
    expect(out[0]).toBe('Revenue fell 25% over the period.');
  });

  it('handles a zero starting value and a flat series', () => {
    expect(buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, [['2025-01-01', 0], ['2025-02-01', 1200]])[0])
      .toBe('Revenue rose from 0 to 1.2k over the period.');
    expect(buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, [['2025-01-01', 5], ['2025-02-01', 5]])[0])
      .toBe('Revenue was flat over the period.');
  });

  it('flags points more than 2 standard deviations from the mean', () => {
    const rows = Array.from({ length: 12 }, (_, i) => [`2025-${String(i + 1).padStart(2, '0')}-01`, i === 6 ? 1000 : 100]);
    const out = buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, rows);
    expect(out).toContain('1 point is unusually far from the average.');
  });

  it('handles a single point', () => {
    expect(buildInsights({ type: 'line', x: 0, y: [1] }, lineCols, [['2025-01-01', '42']]))
      .toEqual(['Revenue was 42 on 2025-01-01.']);
  });
});

describe('buildInsights — kpi and others', () => {
  it('states each KPI value', () => {
    const out = buildInsights({ type: 'kpi', values: [0, 1] },
      [col('total_revenue', 'number'), col('orders', 'number')], [['1234567.891', 42]]);
    expect(out).toEqual(['Total revenue is 1,234,567.89.', 'Orders is 42.']);
  });

  it('returns nothing for tables, empty results or missing config', () => {
    expect(buildInsights({ type: 'table' }, regionCols, [['A', 1]])).toEqual([]);
    expect(buildInsights({ type: 'bar', x: 0, y: [1] }, regionCols, [])).toEqual([]);
    expect(buildInsights(null, regionCols, [['A', 1]])).toEqual([]);
  });
});

describe('value helpers', () => {
  it('parses and formats numbers', () => {
    expect(toNumber('12.5')).toBe(12.5);
    expect(toNumber('abc')).toBeNull();
    expect(toNumber('')).toBeNull();
    expect(formatNumber(1234.567)).toBe('1,234.57');
    expect(compactNumber(2500000)).toBe('2.5M');
    expect(compactNumber(999)).toBe('999');
  });

  it('keeps bare dates as-is', () => {
    expect(formatDate('2025-01-31')).toBe('2025-01-31');
  });
});
