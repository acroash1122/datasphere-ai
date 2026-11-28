import { CHART_TYPES } from '../../lib/recommendChart';

// ═══════════════════════════════════════════════════════════
// Manual chart-type override (UC-7.3)
// ═══════════════════════════════════════════════════════════
// Types that don't fit the data (e.g. a line chart with no date column)
// stay in the list but are disabled, so the user can see why.

export const CHART_LABELS = {
  kpi:   'KPI cards',
  line:  'Line chart',
  bar:   'Bar chart',
  pie:   'Pie chart',
  table: 'Table',
};

const REASONS = {
  kpi:  'needs exactly one row with a number',
  line: 'needs a date column and a number column',
  bar:  'needs a text column and a number column',
  pie:  'needs a text column and a number column',
};

export default function ChartTypePicker({ value, onChange, available = ['table'], disabled = false }) {
  return (
    <label className="flex flex-wrap sm:flex-nowrap items-center gap-2 text-xs text-dark-400 min-w-0 max-w-full">
      <span>Chart type</span>
      <select
        aria-label="Chart type"
        value={CHART_TYPES.includes(value) ? value : 'table'}
        disabled={disabled}
        onChange={e => onChange?.(e.target.value)}
        className="bg-dark-900 border border-dark-600 rounded-lg px-2.5 py-1.5 text-xs text-dark-200 min-w-0 max-w-full
                   focus:border-primary-500 transition-all disabled:opacity-50">
        {CHART_TYPES.map(type => {
          const ok = available.includes(type);
          return (
            <option key={type} value={type} disabled={!ok}>
              {CHART_LABELS[type]}{ok ? '' : ` (${REASONS[type]})`}
            </option>
          );
        })}
      </select>
    </label>
  );
}
