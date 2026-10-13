import { describe, it, expect } from 'vitest';
import {
  recommendChart, compatibleTypes, chartConfigFor, isConfigValid,
} from '../lib/recommendChart';

const col = (name, kind) => ({ name, kind });

const monthly = {
  columns: [col('month', 'date'), col('revenue', 'number')],
  rows: [['2025-01-01', 100], ['2025-02-01', 120], ['2025-03-01', 150]],
};
const byRegion = {
  columns: [col('region', 'text'), col('revenue', 'number')],
  rows: [['East', 390], ['North', 340], ['South', 150], ['West', 120]],
};

describe('recommendChart', () => {
  it('returns empty for no rows', () => {
    expect(recommendChart(monthly.columns, [])).toEqual({ type: 'empty' });
  });

  it('picks a line chart for date + number ("monthly revenue in 2025")', () => {
    expect(recommendChart(monthly.columns, monthly.rows, 'monthly revenue in 2025'))
      .toEqual({ type: 'line', x: 0, y: [1] });
  });

  it('picks a bar chart for text + number ("revenue by region")', () => {
    expect(recommendChart(byRegion.columns, byRegion.rows, 'revenue by region'))
      .toEqual({ type: 'bar', x: 0, y: [1] });
  });

  it('picks a pie chart only when the question asks for a proportion', () => {
    for (const q of ['share of orders by category', 'breakdown of revenue', 'distribution by region',
                     'percentage of sales per region', 'Proportion of customers']) {
      expect(recommendChart(byRegion.columns, byRegion.rows, q)).toEqual({ type: 'pie', label: 0, value: 1 });
    }
  });

  it('does not pick pie without proportion words', () => {
    expect(recommendChart(byRegion.columns, byRegion.rows, 'orders by category').type).toBe('bar');
    expect(recommendChart(byRegion.columns, byRegion.rows).type).toBe('bar');
  });

  it('falls back from pie to bar for > 8 rows, negatives or several measures', () => {
    const many = Array.from({ length: 9 }, (_, i) => [`c${i}`, i + 1]);
    expect(recommendChart(byRegion.columns, many, 'share by category').type).toBe('bar');

    const negative = [['A', 10], ['B', -2]];
    expect(recommendChart(byRegion.columns, negative, 'share by category').type).toBe('bar');

    const twoMeasures = {
      columns: [col('category', 'text'), col('orders', 'number'), col('revenue', 'number')],
      rows: [['A', 1, 10], ['B', 2, 20]],
    };
    expect(recommendChart(twoMeasures.columns, twoMeasures.rows, 'share of orders'))
      .toEqual({ type: 'bar', x: 0, y: [1, 2] });
  });

  it('accepts numbers that arrive as strings for the pie positivity check', () => {
    const rows = [['A', '10.5'], ['B', '4']];
    expect(recommendChart(byRegion.columns, rows, 'share by category').type).toBe('pie');
  });

  it('picks KPI for a single row with numbers', () => {
    const columns = [col('total_revenue', 'number'), col('orders', 'number')];
    expect(recommendChart(columns, [[12345.6, 42]], 'total revenue')).toEqual({ type: 'kpi', values: [0, 1] });
  });

  it('picks KPI over pie for a single row even with proportion words', () => {
    expect(recommendChart(byRegion.columns, [['East', 5]], 'share of East').type).toBe('kpi');
  });

  it('falls back to a table when there are more than 30 categories', () => {
    const rows = Array.from({ length: 31 }, (_, i) => [`customer ${i}`, i]);
    expect(recommendChart(byRegion.columns, rows, 'revenue per customer')).toEqual({ type: 'table' });
  });

  it('allows exactly 30 categories as a bar chart', () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`customer ${i}`, i]);
    expect(recommendChart(byRegion.columns, rows).type).toBe('bar');
  });

  it('falls back to a table when there is no number column', () => {
    const columns = [col('name', 'text'), col('email', 'text')];
    expect(recommendChart(columns, [['a', 'b'], ['c', 'd']])).toEqual({ type: 'table' });
  });

  it('caps line/bar series at four', () => {
    const columns = [col('month', 'date'), ...['a', 'b', 'c', 'd', 'e'].map(n => col(n, 'number'))];
    const chart = recommendChart(columns, [['2025-01-01', 1, 2, 3, 4, 5], ['2025-02-01', 1, 2, 3, 4, 5]]);
    expect(chart).toEqual({ type: 'line', x: 0, y: [1, 2, 3, 4] });
  });
});

describe('compatibleTypes', () => {
  it('offers line only with a date column', () => {
    expect(compatibleTypes(monthly.columns, monthly.rows)).toEqual(['line', 'table']);
    expect(compatibleTypes(byRegion.columns, byRegion.rows)).not.toContain('line');
  });

  it('offers bar and pie for text + number', () => {
    expect(compatibleTypes(byRegion.columns, byRegion.rows)).toEqual(['bar', 'pie', 'table']);
  });

  it('offers kpi only for exactly one row with a number', () => {
    expect(compatibleTypes(byRegion.columns, [['East', 5]])).toEqual(['kpi', 'bar', 'pie', 'table']);
    expect(compatibleTypes(byRegion.columns, byRegion.rows)).not.toContain('kpi');
    expect(compatibleTypes([col('name', 'text')], [['x']])).toEqual(['table']);
  });

  it('offers only table for empty results', () => {
    expect(compatibleTypes(monthly.columns, [])).toEqual(['table']);
  });
});

describe('chartConfigFor / isConfigValid', () => {
  it('builds a config for a compatible override and rejects an incompatible one', () => {
    expect(chartConfigFor('pie', byRegion.columns, byRegion.rows)).toEqual({ type: 'pie', label: 0, value: 1 });
    expect(chartConfigFor('line', byRegion.columns, byRegion.rows)).toBeNull();
    expect(chartConfigFor('table', byRegion.columns, byRegion.rows)).toEqual({ type: 'table' });
  });

  it('validates saved configs against the current columns', () => {
    expect(isConfigValid({ type: 'bar', x: 0, y: [1] }, byRegion.columns, byRegion.rows)).toBe(true);
    expect(isConfigValid({ type: 'bar', x: 1, y: [0] }, byRegion.columns, byRegion.rows)).toBe(false);
    expect(isConfigValid({ type: 'line', x: 0, y: [1] }, byRegion.columns, byRegion.rows)).toBe(false);
    expect(isConfigValid(null, byRegion.columns, byRegion.rows)).toBe(false);
  });
});
