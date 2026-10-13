import { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';
import {
  recommendChart, compatibleTypes, chartConfigFor, isConfigValid, MAX_PIE_SLICES,
} from '../../lib/recommendChart';
import {
  buildInsights, toNumber, toDate, formatDate, formatNumber, compactNumber, humanize,
} from '../../lib/insights';
import ResultsGrid from '../results/ResultsGrid';
import ChartTypePicker from './ChartTypePicker';

// ═══════════════════════════════════════════════════════════
// ChartView (plan steps 6.2 + 6.3)
// ═══════════════════════════════════════════════════════════
// One component for every chart type: KPI cards, bar, line, pie, table.
// The recommender picks the type; the user can override it (incompatible
// types are disabled). A "Data" tab always shows the raw results grid and
// the auto-generated summary sits below the chart.

// Categorical palette, dark-surface steps, in fixed order (never cycled).
// Slot order is the colour-blind-safety mechanism — don't reorder.
export const SERIES_COLORS = [
  '#3987e5', '#d95926', '#199e70', '#c98500',
  '#d55181', '#008300', '#9085e9', '#e66767',
];
const OTHER_COLOR = '#64748b'; // dark-500: the folded "Other" slice

// Recessive axes/grid + text tokens (tailwind dark-* scale).
const AXIS = { stroke: '#475569', tick: { fill: '#94a3b8', fontSize: 11 } };
const GRID = '#334155';
const TOOLTIP_PROPS = {
  contentStyle: { background: '#0f172a', border: '1px solid #334155', borderRadius: 12, fontSize: 12 },
  labelStyle: { color: '#e2e8f0', fontWeight: 600 },
  itemStyle: { color: '#cbd5e1' },
  cursor: { fill: 'rgba(148, 163, 184, 0.08)' },
};
const LEGEND_PROPS = { wrapperStyle: { fontSize: 12, color: '#cbd5e1' } };

// ── Data shaping ──────────────────────────────────────────

const seriesOf = (chart, columns) =>
  (chart.y || []).map((i, n) => ({ key: `s${n}`, index: i, name: humanize(columns[i]?.name) }));

function barData(chart, columns, rows) {
  const series = seriesOf(chart, columns);
  return {
    series,
    data: rows.map(r => {
      const point = { label: r[chart.x] === null || r[chart.x] === undefined ? '(blank)' : String(r[chart.x]) };
      series.forEach(s => { point[s.key] = toNumber(r[s.index]); });
      return point;
    }),
  };
}

// Month-level data (every point on the 1st at midnight) gets "Jan 2025" ticks.
function dateTickFormatter(dates) {
  const monthly = dates.length > 0 && dates.every(d => d.getDate() === 1 && !d.getHours() && !d.getMinutes());
  return monthly
    ? d => d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : d => formatDate(d);
}

function lineData(chart, columns, rows) {
  const series = seriesOf(chart, columns);
  const points = rows
    .map(r => ({ r, date: toDate(r[chart.x]) }))
    .filter(p => p.date)
    .sort((a, b) => a.date - b.date);
  const fmt = dateTickFormatter(points.map(p => p.date));
  return {
    series,
    data: points.map(({ r, date }) => {
      const point = { label: fmt(date) };
      series.forEach(s => { point[s.key] = toNumber(r[s.index]); });
      return point;
    }),
  };
}

// Pie slices must be positive; past 8 slices the tail folds into "Other".
function pieData(chart, rows) {
  const slices = rows
    .map(r => ({ name: r[chart.label] === null || r[chart.label] === undefined ? '(blank)' : String(r[chart.label]),
                 value: toNumber(r[chart.value]) }))
    .filter(s => s.value !== null && s.value > 0)
    .sort((a, b) => b.value - a.value);
  if (slices.length <= MAX_PIE_SLICES) return slices;
  const head = slices.slice(0, MAX_PIE_SLICES - 1);
  const rest = slices.slice(MAX_PIE_SLICES - 1).reduce((s, x) => s + x.value, 0);
  return [...head, { name: 'Other', value: rest, other: true }];
}

// ── Chart bodies ──────────────────────────────────────────

function KpiCards({ chart, columns, rows }) {
  const row = rows[0] || [];
  return (
    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(160px,1fr))]">
      {(chart.values || []).map(i => (
        <div key={i} className="bg-dark-900/60 border border-dark-700/50 rounded-xl px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-dark-400">{humanize(columns[i]?.name)}</p>
          <p className="mt-1 text-3xl font-bold text-dark-100 tabular-nums" data-testid="kpi-value">
            {formatNumber(row[i])}
          </p>
        </div>
      ))}
    </div>
  );
}

function BarBody({ chart, columns, rows }) {
  const { series, data } = useMemo(() => barData(chart, columns, rows), [chart, columns, rows]);
  const crowded = data.length > 8;
  return (
    <ResponsiveContainer width="100%" height={320}>
      <BarChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: crowded ? 48 : 8 }} barCategoryGap="20%" barGap={2}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" {...AXIS} interval={0}
          angle={crowded ? -35 : 0} textAnchor={crowded ? 'end' : 'middle'} height={crowded ? 60 : 30} />
        <YAxis {...AXIS} tickFormatter={compactNumber} width={56} />
        <Tooltip {...TOOLTIP_PROPS} formatter={v => formatNumber(v)} />
        {series.length > 1 && <Legend {...LEGEND_PROPS} />}
        {series.map((s, n) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} fill={SERIES_COLORS[n]} radius={[4, 4, 0, 0]} maxBarSize={56} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

function LineBody({ chart, columns, rows }) {
  const { series, data } = useMemo(() => lineData(chart, columns, rows), [chart, columns, rows]);
  return (
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={data} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" {...AXIS} minTickGap={24} />
        <YAxis {...AXIS} tickFormatter={compactNumber} width={56} />
        <Tooltip {...TOOLTIP_PROPS} cursor={{ stroke: '#64748b', strokeWidth: 1 }} formatter={v => formatNumber(v)} />
        {series.length > 1 && <Legend {...LEGEND_PROPS} />}
        {series.map((s, n) => (
          <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={SERIES_COLORS[n]}
            strokeWidth={2} dot={data.length <= 24 ? { r: 3 } : false} activeDot={{ r: 5 }} connectNulls />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

function PieBody({ chart, rows }) {
  const data = useMemo(() => pieData(chart, rows), [chart, rows]);
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <ResponsiveContainer width="100%" height={320}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%"
          paddingAngle={1} stroke="#1e293b" strokeWidth={2} isAnimationActive={false}
          label={({ name, percent }) => `${name} ${Math.round(percent * 100)}%`}
          labelLine={{ stroke: '#475569' }}>
          {data.map((d, n) => <Cell key={d.name} fill={d.other ? OTHER_COLOR : SERIES_COLORS[n]} />)}
        </Pie>
        <Tooltip {...TOOLTIP_PROPS}
          formatter={v => `${formatNumber(v)} (${total ? Math.round((v / total) * 100) : 0}%)`} />
        <Legend {...LEGEND_PROPS} />
      </PieChart>
    </ResponsiveContainer>
  );
}

// ── Main component ────────────────────────────────────────

export default function ChartView({
  columns = [],
  rows = [],
  question = '',
  rowCount,
  durationMs,
  truncated = false,
  initialChart = null,
  onChartChange,
  onPin,
  readOnly = false,
  defaultTab = 'chart',
}) {
  const recommended = useMemo(() => {
    if (initialChart && isConfigValid(initialChart, columns, rows)) return initialChart;
    return recommendChart(columns, rows, question);
  }, [initialChart, columns, rows, question]);

  const [chart, setChart] = useState(recommended);
  const [tab, setTab] = useState(defaultTab);
  const [pinState, setPinState] = useState('idle'); // idle | saving | saved | error

  useEffect(() => { setChart(recommended); setPinState('idle'); }, [recommended]);

  const available = useMemo(() => compatibleTypes(columns, rows), [columns, rows]);
  const insights = useMemo(() => buildInsights(chart, columns, rows), [chart, columns, rows]);

  const changeType = type => {
    const next = chartConfigFor(type, columns, rows);
    if (!next) return;
    setChart(next);
    setPinState('idle');
    onChartChange?.(next);
  };

  const handlePin = async () => {
    if (!onPin || pinState === 'saving') return;
    setPinState('saving');
    try {
      await onPin(chart);
      setPinState('saved');
    } catch {
      setPinState('error');
    }
  };

  const grid = (
    <ResultsGrid columns={columns} rows={rows} rowCount={rowCount} durationMs={durationMs}
      truncated={truncated} filename={question || 'datasphere-results'} />
  );

  const body = (() => {
    switch (chart.type) {
      case 'empty': return (
        <div className="bg-dark-900/60 border border-dark-700/50 rounded-xl px-4 py-8 text-center text-sm text-dark-500">
          The query ran successfully but returned no rows.
        </div>
      );
      case 'kpi':  return <KpiCards chart={chart} columns={columns} rows={rows} />;
      case 'bar':  return <BarBody chart={chart} columns={columns} rows={rows} />;
      case 'line': return <LineBody chart={chart} columns={columns} rows={rows} />;
      case 'pie':  return <PieBody chart={chart} rows={rows} />;
      default:     return grid;
    }
  })();

  const tabCls = active =>
    `px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
      active ? 'bg-primary-600/20 text-primary-300 border border-primary-500/30'
             : 'text-dark-400 hover:text-dark-200 border border-transparent'}`;

  return (
    <div className="space-y-4" data-testid="chart-view" data-chart-type={chart.type}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'chart'} className={tabCls(tab === 'chart')}
            onClick={() => setTab('chart')}>Chart</button>
          <button type="button" role="tab" aria-selected={tab === 'data'} className={tabCls(tab === 'data')}
            onClick={() => setTab('data')}>Data</button>
        </div>
        <div className="flex items-center gap-3">
          {!readOnly && chart.type !== 'empty' && (
            <ChartTypePicker value={chart.type} available={available} onChange={changeType} />
          )}
          {!readOnly && onPin && chart.type !== 'empty' && (
            <button type="button" onClick={handlePin} disabled={pinState === 'saving' || pinState === 'saved'}
              className="btn-primary !px-3 !py-1.5 !text-xs !rounded-lg disabled:opacity-60 disabled:cursor-not-allowed">
              {pinState === 'saving' ? 'Pinning...' : pinState === 'saved' ? 'Pinned' : pinState === 'error' ? 'Retry pin' : 'Pin to insights'}
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {tab === 'data' ? grid : body}

      {/* Auto-generated summary (local templates, no LLM) */}
      {tab === 'chart' && insights.length > 0 && (
        <div className="bg-primary-500/5 border border-primary-500/20 rounded-xl px-4 py-3" data-testid="insights">
          <h4 className="text-xs font-semibold text-primary-300 uppercase tracking-wider mb-1.5">Auto-generated summary</h4>
          <ul className="space-y-1">
            {insights.map((line, i) => <li key={i} className="text-sm text-dark-200">{line}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
