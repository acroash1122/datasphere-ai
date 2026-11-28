import { useEffect, useMemo, useState } from 'react';
import { formatDate, formatNumber } from '../../lib/insights';
import { downloadCSV, csvFilename } from '../../lib/csv';

// ═══════════════════════════════════════════════════════════
// Results grid (plan step 5.3)
// ═══════════════════════════════════════════════════════════
// Client-side pagination (50 rows a page; the server caps results at
// 1,000 rows), a header with row count + duration + truncation note,
// and CSV export of the full result (UC-6.6).

export const PAGE_SIZE = 50;
export const ROW_CAP = 1000;

function Cell({ value, kind }) {
  if (value === null || value === undefined) {
    return <span className="text-muted italic">null</span>;
  }
  if (kind === 'number') return formatNumber(value);
  if (kind === 'date') return formatDate(value);
  if (kind === 'boolean') return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export default function ResultsGrid({
  columns = [],
  rows = [],
  rowCount,
  durationMs,
  truncated = false,
  filename = 'datasphere-results',
  pageSize = PAGE_SIZE,
  showExport = true,
}) {
  const [page, setPage] = useState(0);
  const total = rowCount ?? rows.length;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));

  // New result → back to the first page.
  useEffect(() => { setPage(0); }, [rows]);

  const visible = useMemo(
    () => rows.slice(page * pageSize, (page + 1) * pageSize),
    [rows, page, pageSize],
  );

  const from = rows.length === 0 ? 0 : page * pageSize + 1;
  const to = Math.min((page + 1) * pageSize, rows.length);

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-dark-400">
          <span data-testid="row-count">
            <span className="font-semibold text-dark-200">{total.toLocaleString('en-US')}</span> row{total === 1 ? '' : 's'}
          </span>
          {durationMs !== undefined && durationMs !== null && (
            <span>· {durationMs.toLocaleString('en-US')} ms</span>
          )}
          {truncated && (
            <span className="text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-0.5">
              Truncated at {ROW_CAP.toLocaleString('en-US')} rows
            </span>
          )}
        </div>
        {showExport && rows.length > 0 && (
          <button type="button"
            onClick={() => downloadCSV(csvFilename(filename), columns, rows)}
            className="btn-secondary !px-3 !py-1.5 !text-xs !rounded-lg">
            Export CSV
          </button>
        )}
      </div>

      {/* Table */}
      {rows.length === 0 ? (
        <div className="bg-dark-900/60 border border-dark-700/50 rounded-xl px-4 py-6 text-center text-sm text-muted">
          The query ran successfully but returned no rows.
        </div>
      ) : (
        <div className="table-scroll result-table-scroll rounded-lg border border-dark-700" role="region" aria-label="Query result table" tabIndex={0}>
          <table className="min-w-full text-sm">
            <caption className="sr-only">Query results. {rows.length} available rows. Use pagination to view more rows.</caption>
            <thead className="bg-dark-900/80">
              <tr>
                {columns.map((c, i) => (
                  <th key={i} scope="col"
                    className={`px-3 py-2 font-semibold text-xs uppercase tracking-wider text-dark-400 whitespace-nowrap
                                ${c.kind === 'number' ? 'text-right' : 'text-left'}`}>
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-dark-700/40">
              {visible.map((row, r) => (
                <tr key={page * pageSize + r} className="hover:bg-dark-700/20">
                  {columns.map((c, i) => (
                    <td key={i}
                      className={`px-3 py-1.5 whitespace-nowrap text-dark-200
                                  ${c.kind === 'number' ? 'text-right font-mono tabular-nums' : ''}`}>
                      <Cell value={row[i]} kind={c.kind} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {rows.length > pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-dark-400">
          <span data-testid="page-range">
            Showing {from.toLocaleString('en-US')}–{to.toLocaleString('en-US')} of {rows.length.toLocaleString('en-US')}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
              className="btn-secondary !px-3 !py-1 !text-xs !rounded-lg disabled:opacity-40 disabled:cursor-not-allowed">
              Previous
            </button>
            <span>Page {page + 1} of {pageCount}</span>
            <button type="button" onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))} disabled={page >= pageCount - 1}
              className="btn-secondary !px-3 !py-1 !text-xs !rounded-lg disabled:opacity-40 disabled:cursor-not-allowed">
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
