// ═══════════════════════════════════════════════════════════
// Rule-based chart recommender (SDD Algorithm 10, corrected)
// ═══════════════════════════════════════════════════════════
// Uses the column kinds the backend returns with every result
// (number | date | boolean | text) plus the user's question text.
//
// Fix over the SDD: Algorithm 10 checked "category + number → bar" before
// the pie rule, so pie could never be returned. Here pie is checked first
// and only for parts-of-a-whole questions (share, breakdown, ...).
//
// The returned config holds column indices and is exactly what gets saved
// as `chart_config` for a pinned insight (API_CONTRACT §3):
//   { type: 'kpi'|'line'|'bar'|'pie'|'table'|'empty', x?, y?, label?, value?, values? }

import { toNumber } from './insights';

export const CHART_TYPES = ['kpi', 'line', 'bar', 'pie', 'table'];

export const MAX_SERIES = 4;          // bar / line series drawn at once
export const MAX_PIE_SLICES = 8;
export const MAX_BAR_CATEGORIES = 30;

const PROPORTION_WORDS = /proportion|share|breakdown|distribution|percent/i;

const chartKind = kind => kind === 'string' ? 'text' : kind;

const indicesOf = (columns, kind) =>
  columns.flatMap((c, i) => (chartKind(c.kind) === kind ? [i] : []));

function analyse(columns = [], rows = []) {
  return {
    nums:  indicesOf(columns, 'number'),
    dates: indicesOf(columns, 'date'),
    texts: indicesOf(columns, 'text'),
    rowCount: rows.length,
  };
}

export function recommendChart(columns = [], rows = [], questionText = '') {
  const { nums, dates, texts } = analyse(columns, rows);

  if (!Array.isArray(rows) || rows.length === 0) return { type: 'empty' };

  // A single row with numbers is a headline figure, not a chart.
  if (rows.length === 1 && nums.length >= 1) return { type: 'kpi', values: nums };

  if (dates.length && nums.length) {
    return { type: 'line', x: dates[0], y: nums.slice(0, MAX_SERIES) };
  }

  if (texts.length && nums.length) {
    const isProportion = PROPORTION_WORDS.test(questionText || '');
    const allPositive = rows.every(r => (toNumber(r[nums[0]]) ?? 0) > 0);
    if (isProportion && nums.length === 1 && rows.length <= MAX_PIE_SLICES && allPositive) {
      return { type: 'pie', label: texts[0], value: nums[0] };
    }
    if (new Set(rows.map(r => r[texts[0]])).size <= MAX_BAR_CATEGORIES) {
      return { type: 'bar', x: texts[0], y: nums.slice(0, MAX_SERIES) };
    }
  }

  return { type: 'table' };
}

// Chart types that make sense for this data — used to grey out invalid
// manual overrides (UC-7.3). The table is always available.
export function compatibleTypes(columns = [], rows = []) {
  const { nums, dates, texts } = analyse(columns, rows);
  if (!Array.isArray(rows) || rows.length === 0) return ['table'];

  const types = [];
  if (rows.length === 1 && nums.length >= 1) types.push('kpi');
  if (dates.length && nums.length) types.push('line');
  if (texts.length && nums.length) types.push('bar', 'pie');
  types.push('table');
  return types;
}

// Build the config for a type the user picked from the override menu.
// Returns null when that type does not fit the data.
export function chartConfigFor(type, columns = [], rows = []) {
  if (!compatibleTypes(columns, rows).includes(type)) return null;
  const { nums, dates, texts } = analyse(columns, rows);
  switch (type) {
    case 'kpi':   return { type, values: nums };
    case 'line':  return { type, x: dates[0], y: nums.slice(0, MAX_SERIES) };
    case 'bar':   return { type, x: texts[0], y: nums.slice(0, MAX_SERIES) };
    case 'pie':   return { type, label: texts[0], value: nums[0] };
    default:      return { type: 'table' };
  }
}

// A saved/overridden config is only usable if its indices still point at
// columns of the right kind (the schema may have changed since pinning).
export function isConfigValid(chart, columns = [], rows = []) {
  if (!chart || !chart.type) return false;
  if (chart.type === 'table') return true;
  if (chart.type === 'empty') return rows.length === 0;
  if (!compatibleTypes(columns, rows).includes(chart.type)) return false;

  const kindAt = i => chartKind(columns[i]?.kind);
  const allNumbers = list => Array.isArray(list) && list.length > 0 && list.every(i => kindAt(i) === 'number');
  switch (chart.type) {
    case 'kpi':  return allNumbers(chart.values);
    case 'line': return kindAt(chart.x) === 'date' && allNumbers(chart.y);
    case 'bar':  return kindAt(chart.x) === 'text' && allNumbers(chart.y);
    case 'pie':  return kindAt(chart.label) === 'text' && kindAt(chart.value) === 'number';
    default:     return false;
  }
}
