// ═══════════════════════════════════════════════════════════
// CSV export (UC-6.6) — RFC 4180
// ═══════════════════════════════════════════════════════════
// Fields containing a comma, quote, CR or LF are wrapped in double quotes
// and inner quotes are doubled. Records end with CRLF.
//
// Text cells that start with = + - @ or a tab/CR are prefixed with a single
// quote so spreadsheet apps don't run them as formulas (CSV injection).
// Plain numbers (including negatives such as "-12.5") are never touched.

const NEEDS_QUOTES = /[",\r\n]/;
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'string' && FORMULA_START.test(value) && !PLAIN_NUMBER.test(value)) return `'${value}`;
  return String(value);
}

export function escapeCSV(value) {
  const text = cellText(value);
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// columns: [{name, kind}] (or plain strings); rows: arrays in column order.
export function toCSV(columns = [], rows = []) {
  const header = columns.map(c => escapeCSV(typeof c === 'string' ? c : c.name));
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(columns.map((_, i) => escapeCSV(row[i])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

// Turns any question/title into a safe file name.
export function csvFilename(base = 'datasphere-results') {
  const slug = String(base).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${slug || 'datasphere-results'}.csv`;
}

// Triggers a browser download. The BOM makes Excel read the file as UTF-8.
export function downloadCSV(filename, columns, rows) {
  const blob = new Blob(['﻿', toCSV(columns, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return blob;
}
