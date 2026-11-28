// Adapts versioned history to existing renderers; document results stay documents.
export function restoredResponse(turn) {
  const e = turn.response;
  if (!e) return { status: 'ERROR', question: turn.question, trace_id: turn.trace_id,
    message: 'This request was interrupted. Submit a new question to try again.' };
  if (e.version !== 1) return { status: 'ERROR', message: 'This saved response format is not supported.' };
  return {
    status: e.status, question: e.question, message: e.message, query: e.query,
    ...(e.query?.language === 'sql' ? { sql: e.query.value } : {}),
    ...e.analysis, ...e.trace, clarify_message: e.clarify_message, suggest_refresh: e.suggest_refresh,
    execution: e.execution,
    ...(e.result ? { result: { ...e.result, rowCount: e.result.row_count, durationMs: e.result.duration_ms } } : {}),
  };
}

export function turnMessages(turns, connectionId) {
  return turns.flatMap(turn => [
    { id: `${turn.id}-user`, role: 'user', text: turn.question },
    ...(turn.state === 'PENDING' ? [] : [{
      id: turn.id, turnId: turn.id, role: 'ai', connectionId,
      response: restoredResponse(turn), chartConfig: turn.chart_config,
    }]),
  ]);
}
