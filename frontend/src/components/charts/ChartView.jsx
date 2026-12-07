import { useEffect, useMemo, useState, useId } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip,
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
// the auto-generated summary introduces the answer above the chart.

// Categorical palette, dark-surface steps, in fixed order (never cycled).
// Slot order is the colour-blind-safety mechanism — don't reorder.
export const SERIES_COLORS = [
  '#61d5bc', '#d99560', '#8a9bdf', '#c9b36b',
  '#d55181', '#008300', '#9085e9', '#e66767',
];
const OTHER_COLOR = '#64748b'; // dark-500: the folded "Other" slice

// Recessive axes/grid + text tokens (tailwind dark-* scale).
const AXIS = { stroke: 'var(--control-border)', tick: { fill: 'var(--text-muted)', fontSize: 11 } };
const GRID = 'var(--border)';
const TOOLTIP_PROPS = {
  contentStyle: { background: 'var(--surface-raised)', border: '1px solid var(--control-border)', borderRadius: 7, fontSize: 12 },
  labelStyle: { color: 'var(--text)', fontWeight: 600 },
  itemStyle: { color: 'var(--text-muted)' },
  cursor: { fill: 'rgba(148, 163, 184, 0.08)' },
};

// Keep legends outside the plot so wrapping cannot consume its measured height.
function ChartLegend({ items }) {
  return <ul className="chart-legend" aria-label="Chart legend">
    {items.map((item, index) => <li key={index} title={item.name}>
      <span className="chart-legend-swatch" style={{ backgroundColor: item.color }} aria-hidden="true" />
      <span className="truncate">{item.name}</span>
    </li>)}
  </ul>;
}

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
  const crowded = data.length > 8 || data.some(d => d.label.length > 18);
  const label = value => String(value).length > 20 ? `${String(value).slice(0, 19)}…` : value;
  return (
    <div className="space-y-2">
      {crowded && <p className="text-xs text-muted">All {data.length} categories are shown. Scroll within the chart; use Data for full labels and exact values.</p>}
      <div className="chart-scroll" style={{ maxHeight: crowded ? 480 : undefined }} tabIndex={0} role="region" aria-label="Bar chart. Use the Data tab for full labels and values.">
      <div style={{ minWidth: 300, height: crowded ? Math.max(320, data.length * 34) : 320 }}>
      <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout={crowded ? 'vertical' : 'horizontal'} margin={{ top: 8, right: 20, left: 4, bottom: 8 }} barCategoryGap="20%" barGap={2}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        {crowded ? <><XAxis type="number" {...AXIS} tickFormatter={compactNumber} /><YAxis type="category" dataKey="label" {...AXIS} interval={0} width={136} tickFormatter={label} /></>
          : <><XAxis dataKey="label" {...AXIS} interval={0} tickFormatter={label} height={36} /><YAxis {...AXIS} tickFormatter={compactNumber} width={56} /></>}
        <Tooltip {...TOOLTIP_PROPS} formatter={v => formatNumber(v)} />
        {series.map((s, n) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} fill={SERIES_COLORS[n]} radius={crowded ? [0, 4, 4, 0] : [4, 4, 0, 0]} maxBarSize={56} isAnimationActive={false} />
        ))}
      </BarChart>
      </ResponsiveContainer>
      </div></div>
      {series.length > 1 && <ChartLegend items={series.map((s, n) => ({ name: s.name, color: SERIES_COLORS[n] }))} />}
    </div>
  );
}

function LineBody({ chart, columns, rows }) {
  const { series, data } = useMemo(() => lineData(chart, columns, rows), [chart, columns, rows]);
  return (
    <div>
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={data} margin={{ top: 8, right: 16, left: 4, bottom: 8 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" {...AXIS} minTickGap={24} />
        <YAxis {...AXIS} tickFormatter={compactNumber} width={56} />
        <Tooltip {...TOOLTIP_PROPS} cursor={{ stroke: '#64748b', strokeWidth: 1 }} formatter={v => formatNumber(v)} />
        {series.map((s, n) => (
          <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={SERIES_COLORS[n]}
            strokeWidth={2} dot={data.length <= 24 ? { r: 3 } : false} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
    {series.length > 1 && <ChartLegend items={series.map((s, n) => ({ name: s.name, color: SERIES_COLORS[n] }))} />}
    </div>
  );
}

function PieBody({ chart, rows }) {
  const data = useMemo(() => pieData(chart, rows), [chart, rows]);
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div>
    <ResponsiveContainer width="100%" height={300}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%"
          paddingAngle={1} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}
          label={({ percent }) => `${Math.round(percent * 100)}%`}
          labelLine={{ stroke: '#475569' }}>
          {data.map((d, n) => <Cell key={d.name} fill={d.other ? OTHER_COLOR : SERIES_COLORS[n]} />)}
        </Pie>
        <Tooltip {...TOOLTIP_PROPS}
          formatter={v => `${formatNumber(v)} (${total ? Math.round((v / total) * 100) : 0}%)`} />
      </PieChart>
    </ResponsiveContainer>
    <ChartLegend items={data.map((d, n) => ({ name: d.name, color: d.other ? OTHER_COLOR : SERIES_COLORS[n] }))} />
    </div>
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
  const tabId = useId();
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
        <div className="bg-dark-900/60 border border-dark-700/50 rounded-xl px-4 py-8 text-center text-sm text-muted">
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

  const tabCls = () => 'result-tab';

  return (
    <div className="space-y-4" data-testid="chart-view" data-chart-type={chart.type}>
      {/* Auto-generated summary (local templates, no LLM) */}
      {tab === 'chart' && insights.length > 0 && (
        <div className="answer-summary" data-testid="insights">
          <h4 className="text-xs font-medium text-muted mb-2">Auto-generated summary</h4>
          <ul className="space-y-1">
            {insights.map((line, i) => <li key={i} className="text-sm text-dark-200">{line}</li>)}
          </ul>
        </div>
      )}
      {/* Toolbar */}
      <div className="result-toolbar">
        <div className="result-tabs" role="tablist" aria-label="Result view"
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'chart' : event.key === 'End' ? 'data' : tab === 'chart' ? 'data' : 'chart';
            setTab(next);
            event.currentTarget.querySelector(`[data-view="${next}"]`)?.focus();
          }}>
          <button type="button" role="tab" id={`${tabId}-chart`} data-view="chart" aria-controls={`${tabId}-panel`} tabIndex={tab === 'chart' ? 0 : -1} aria-selected={tab === 'chart'} className={tabCls(tab === 'chart')}
            onClick={() => setTab('chart')}>Chart</button>
          <button type="button" role="tab" id={`${tabId}-data`} data-view="data" aria-controls={`${tabId}-panel`} tabIndex={tab === 'data' ? 0 : -1} aria-selected={tab === 'data'} className={tabCls(tab === 'data')}
            onClick={() => setTab('data')}>Data</button>
        </div>
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          {!readOnly && chart.type !== 'empty' && (
            <ChartTypePicker value={chart.type} available={available} onChange={changeType} />
          )}
          {!readOnly && onPin && chart.type !== 'empty' && (
            <button type="button"
              onClick={() => { if (pinState !== 'saving' && pinState !== 'saved') handlePin(); }}
              disabled={pinState === 'saved'}
              aria-disabled={pinState === 'saving' || pinState === 'saved'}
              className="btn-secondary btn-save aria-disabled:opacity-60 aria-disabled:cursor-not-allowed">
              {pinState === 'saving' ? 'Pinning...' : pinState === 'saved' ? 'Pinned' : pinState === 'error' ? 'Retry pin' : 'Pin to insights'}
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div id={`${tabId}-panel`} role="tabpanel" aria-labelledby={`${tabId}-${tab}`} tabIndex={0} className="min-w-0">{tab === 'data' ? grid : body}</div>


    </div>
  );
}
