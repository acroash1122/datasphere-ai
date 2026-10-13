// ═══════════════════════════════════════════════════════════
// Validation panel (mockups M9 / M10)
// ═══════════════════════════════════════════════════════════
// Shows how the SQL got approved (or blocked): validator verdict, the
// validation trace, every generate → validate → correct attempt, the
// intent confidence + linked tables, and the reasoning steps.

const STATUS_STYLE = {
  APPROVED: { label: 'Approved', cls: 'text-green-400 bg-green-500/10 border-green-500/30', icon: '✓' },
  FIXABLE:  { label: 'Fixable',  cls: 'text-amber-400 bg-amber-500/10 border-amber-500/30', icon: '!' },
  BLOCKED:  { label: 'Blocked',  cls: 'text-red-400 bg-red-500/10 border-red-500/30',       icon: '✕' },
};

export function StatusBadge({ status }) {
  const s = STATUS_STYLE[status] || { label: status || 'Unknown', cls: 'text-dark-300 bg-dark-700/50 border-dark-600', icon: '?' };
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-lg border ${s.cls}`}
      data-testid="validation-status">
      <span aria-hidden="true">{s.icon}</span>{s.label.toUpperCase()}
    </span>
  );
}

function Section({ title, children, open = false, count }) {
  return (
    <details open={open} className="group">
      <summary className="cursor-pointer select-none text-xs font-semibold text-dark-400 uppercase tracking-wider
                          hover:text-dark-200 list-none flex items-center gap-2">
        <span className="transition-transform group-open:rotate-90 text-dark-500">▸</span>
        {title}
        {count !== undefined && <span className="text-dark-500 font-normal normal-case">({count})</span>}
      </summary>
      <div className="mt-2 pl-4">{children}</div>
    </details>
  );
}

export default function ValidationPanel({
  validation,
  attempts = [],
  intent,
  plan,
  reasoningTrace = [],
  defaultOpen = false,
}) {
  const trace = validation?.trace || [];
  const errors = validation?.errors || [];
  const confidence = typeof intent?.confidence === 'number' ? Math.round(intent.confidence * 100) : null;
  const tables = plan?.tables?.length ? plan.tables : intent?.target_table ? [intent.target_table] : [];
  const corrected = attempts.length > 1;

  return (
    <div className="bg-dark-900/60 rounded-xl px-4 py-3 border border-dark-700/50 space-y-3" data-testid="validation-panel">
      {/* Verdict + intent summary */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <span className="flex items-center gap-2 text-dark-400">
          Validator <StatusBadge status={validation?.status} />
        </span>
        {corrected && (
          <span className="text-dark-400">Self-corrected in <span className="text-dark-200 font-semibold">{attempts.length}</span> attempts</span>
        )}
        {confidence !== null && (
          <span className="text-dark-400">Confidence
            <span className={`ml-1 font-semibold ${confidence >= 70 ? 'text-green-400' : 'text-amber-400'}`}>{confidence}%</span>
          </span>
        )}
        {intent?.intent && (
          <span className="text-dark-400">Intent <span className="ml-1 text-primary-400">{intent.intent}</span></span>
        )}
        {tables.length > 0 && (
          <span className="text-dark-400">Tables
            {tables.map(t => (
              <span key={t} className="ml-1 font-mono text-dark-200 bg-dark-800 border border-dark-700 rounded px-1.5 py-0.5">{t}</span>
            ))}
          </span>
        )}
      </div>

      {errors.length > 0 && (
        <ul className="space-y-1">
          {errors.map((e, i) => (
            <li key={i} className="text-xs text-red-300 bg-red-500/5 border border-red-500/20 rounded-lg px-2.5 py-1.5">{e}</li>
          ))}
        </ul>
      )}

      {trace.length > 0 && (
        <Section title="Validation trace" count={trace.length} open={defaultOpen}>
          <ol className="space-y-1">
            {trace.map((step, i) => (
              <li key={i} className="text-xs text-dark-300 flex gap-2">
                <span className="text-primary-400 font-mono">{i + 1}.</span><span>{step}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {attempts.length > 0 && (
        <Section title="Attempts" count={attempts.length} open={defaultOpen || corrected}>
          <ol className="relative border-l border-dark-700 space-y-3 ml-1">
            {attempts.map((a, i) => (
              <li key={a.attempt ?? i} className="pl-4 relative" data-testid="attempt">
                <span className={`absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full
                  ${a.status === 'APPROVED' ? 'bg-green-400' : a.status === 'BLOCKED' ? 'bg-red-400' : 'bg-amber-400'}`} />
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-dark-200 font-semibold">Attempt {a.attempt ?? i + 1}</span>
                  <StatusBadge status={a.status} />
                  {typeof a.latency_ms === 'number' && <span className="text-dark-500">{a.latency_ms.toLocaleString('en-US')} ms</span>}
                </div>
                {a.errors?.length > 0 && (
                  <ul className="mt-1 space-y-0.5">
                    {a.errors.map((e, j) => <li key={j} className="text-xs text-amber-300/90">{e}</li>)}
                  </ul>
                )}
                {a.sql && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-dark-500 hover:text-dark-300">SQL</summary>
                    <pre className="mt-1 bg-dark-950 border border-dark-700/50 rounded-lg p-2 text-xs text-blue-300 font-mono whitespace-pre-wrap">{a.sql}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </Section>
      )}

      {reasoningTrace.length > 0 && (
        <Section title="AI reasoning trace" count={reasoningTrace.length} open={defaultOpen}>
          <ol className="space-y-1">
            {reasoningTrace.map((step, i) => (
              <li key={i} className="text-xs text-dark-300 flex gap-2">
                <span className="text-primary-400 font-mono">{i + 1}.</span><span>{step}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}
