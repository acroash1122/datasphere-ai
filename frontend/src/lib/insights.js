// ═══════════════════════════════════════════════════════════
// Local insights (plan step 6.3) — no LLM, no network calls
// ═══════════════════════════════════════════════════════════
// Sentences are built from the result rows with fixed templates, so they
// cost nothing, work offline and can never hallucinate a number.
// The UI labels them "Auto-generated summary".
//
// Rows are arrays (column order = columns), per API_CONTRACT §3.
// The value helpers below are shared by the chart recommender, the
// results grid and the chart components.

// ── Value helpers ─────────────────────────────────────────

// pg can still send numeric/bigint as strings; accept both.
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const pad = n => String(n).padStart(2, '0');

// Date value → JS Date. A bare 'YYYY-MM-DD' is read as a local date so it
// never shifts by a day in time zones west of UTC.
export function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' && DATE_ONLY.test(v)) {
    const [y, m, d] = v.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// 'YYYY-MM-DD', plus ' HH:MM' when the value carries a time of day.
export function formatDate(v) {
  if (typeof v === 'string' && DATE_ONLY.test(v)) return v;
  const d = toDate(v);
  if (!d) return v === null || v === undefined ? '' : String(v);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hasTime = d.getHours() || d.getMinutes() || d.getSeconds();
  return hasTime ? `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

// Full number with thousands separators: 1234.5 → "1,234.5"
export function formatNumber(v) {
  const n = toNumber(v);
  if (n === null) return v === null || v === undefined ? '' : String(v);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// Compact number for sentences and axis ticks: 1234 → "1.2k", 2500000 → "2.5M"
export function compactNumber(v) {
  const n = toNumber(v);
  if (n === null) return String(v ?? '');
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${+(n / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
  return `${+n.toFixed(2)}`;
}

// "total_revenue" → "total revenue"
export const humanize = name => String(name ?? '').replace(/_/g, ' ').trim();

const pct = n => `${Math.round(n * 100)}%`;
const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const labelOf = v => (v === null || v === undefined || v === '' ? '(blank)' : String(v));

// "revenue" → "total revenue"; a name that already says total is left alone.
const totalOf = metric => (/^(total|sum)\b/i.test(metric) ? metric : `total ${metric}`);

// ── Insight templates ─────────────────────────────────────

function categoryInsights(chart, columns, rows) {
  const label = chart.x ?? chart.label;
  const value = Array.isArray(chart.y) ? chart.y[0] : chart.value;
  if (label === undefined || value === undefined || !columns[value]) return [];

  const metric = humanize(columns[value].name);
  const items = rows
    .map(r => ({ label: labelOf(r[label]), value: toNumber(r[value]) }))
    .filter(it => it.value !== null);
  if (items.length === 0) return [];

  const sorted = [...items].sort((a, b) => b.value - a.value);
  const [first, second] = sorted;
  const last = sorted[sorted.length - 1];

  if (sorted.length === 1) {
    return [`${first.label} has ${metric} of ${compactNumber(first.value)}.`];
  }

  const out = [];
  const total = items.reduce((s, it) => s + it.value, 0);
  const hasNegative = items.some(it => it.value < 0);

  if (!hasNegative && total > 0) {
    out.push(`${first.label} leads with ${pct(first.value / total)} of ${totalOf(metric)}, ` +
             `ahead of ${second.label} (${pct(second.value / total)}).`);
  } else if (total === 0 && !hasNegative) {
    out.push(`Every ${metric} value is zero.`);
    return out;
  } else {
    // Shares are meaningless once negatives are involved; compare values instead.
    out.push(`${first.label} is highest at ${compactNumber(first.value)}, ` +
             `ahead of ${second.label} (${compactNumber(second.value)}).`);
  }
  if (sorted.length > 2) out.push(`${last.label} is lowest at ${compactNumber(last.value)}.`);
  return out;
}

function lineInsights(chart, columns, rows) {
  const x = chart.x;
  const y = Array.isArray(chart.y) ? chart.y[0] : chart.y;
  if (x === undefined || y === undefined || !columns[y]) return [];

  const metric = humanize(columns[y].name);
  const pts = rows
    .map(r => ({ raw: r[x], date: toDate(r[x]), value: toNumber(r[y]) }))
    .filter(p => p.date && p.value !== null)
    .sort((a, b) => a.date - b.date);
  if (pts.length === 0) return [];

  if (pts.length === 1) {
    return [`${cap(metric)} was ${compactNumber(pts[0].value)} on ${formatDate(pts[0].raw)}.`];
  }

  const out = [];
  const a = pts[0].value, b = pts[pts.length - 1].value;
  if (a === b) {
    out.push(`${cap(metric)} was flat over the period.`);
  } else if (a !== 0) {
    out.push(`${cap(metric)} ${b > a ? 'rose' : 'fell'} ${pct(Math.abs(b - a) / Math.abs(a))} over the period.`);
  } else {
    out.push(`${cap(metric)} ${b > a ? 'rose' : 'fell'} from 0 to ${compactNumber(b)} over the period.`);
  }

  const peak = pts.reduce((m, p) => (p.value > m.value ? p : m));
  out.push(`The peak was ${compactNumber(peak.value)} on ${formatDate(peak.raw)}.`);

  const vals = pts.map(p => p.value);
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const outliers = sd > 0 ? vals.filter(v => Math.abs(v - mean) > 2 * sd).length : 0;
  if (outliers) out.push(`${outliers} point${outliers > 1 ? 's are' : ' is'} unusually far from the average.`);
  return out;
}

function kpiInsights(chart, columns, rows) {
  if (rows.length === 0) return [];
  const indices = chart.values ?? (chart.value !== undefined ? [chart.value] : []);
  return indices
    .filter(i => columns[i])
    .map(i => ({ name: humanize(columns[i].name), value: toNumber(rows[0][i]) }))
    .filter(k => k.value !== null)
    .map(k => `${cap(k.name)} is ${formatNumber(k.value)}.`);
}

// chart = config returned by recommendChart (or a manual override).
// Returns an array of sentences; empty when nothing useful can be said.
export function buildInsights(chart, columns = [], rows = []) {
  if (!chart || !Array.isArray(rows) || rows.length === 0) return [];
  switch (chart.type) {
    case 'bar':
    case 'pie':  return categoryInsights(chart, columns, rows);
    case 'line': return lineInsights(chart, columns, rows);
    case 'kpi':  return kpiInsights(chart, columns, rows);
    default:     return [];
  }
}
