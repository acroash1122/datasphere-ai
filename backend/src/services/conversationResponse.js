// Versioned transport/storage format shared by every future business DB driver.
// This module has no database client. BSON-specific values should arrive as Extended JSON.
const MAX_ITEMS = 1000;
const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function snapshot(result) {
  if (!result) return null;
  const documents = result.kind === 'documents';
  const source = documents ? result.documents || [] : result.rows || [];
  const out = {
    kind: documents ? 'documents' : 'table',
    ...(documents ? { documents: [] } : { columns: result.columns || [], rows: [] }),
    row_count: result.row_count ?? result.rowCount ?? source.length,
    truncated: Boolean(result.truncated),
    duration_ms: result.duration_ms ?? result.durationMs ?? null,
    snapshot_truncated: false,
  };
  const items = documents ? out.documents : out.rows;
  let bytes = Buffer.byteLength(JSON.stringify(out));
  if (bytes > MAX_SNAPSHOT_BYTES) throw new Error('Result metadata exceeds snapshot storage limit');
  for (const item of source) {
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length >= MAX_ITEMS || bytes + size > MAX_SNAPSHOT_BYTES) {
      out.snapshot_truncated = true;
      break;
    }
    items.push(item);
    bytes += size;
  }
  return out;
}

function toEnvelope(response, context) {
  const query = response.query || (response.sql ? { language: 'sql', value: response.sql } : null);
  const out = {
    version: 1, status: response.status || 'ERROR', question: context.question,
    message: response.message || response.error || null,
    query,
    analysis: {
      intent: response.intent ?? null, plan: response.plan ?? null,
      validation: response.validation ?? null, attempts: response.attempts || [],
      reasoning_trace: response.reasoning_trace || [],
    },
    clarify_message: response.clarify_message ?? null,
    ...(response.error_code ? { error_code: response.error_code } : {}),
    suggest_refresh: Boolean(response.suggest_refresh),
    ...(typeof response.can_pin === 'boolean' ? { can_pin: response.can_pin } : {}),
    result: snapshot(response.result),
    execution: {
      connection_id: context.connection_id, database_type: context.database_type,
      schema_hash: context.schema_hash || null,
      completed_at: new Date().toISOString(),
    },
    trace: { trace_id: response.trace_id || context.trace_id, source_trace_id: response.source_trace_id || null },
  };
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_RESPONSE_BYTES) {
    throw new Error('History response exceeds storage limit');
  }
  return out;
}

// Compatibility at the existing PostgreSQL UI/API edge only; storage stays neutral.
function toPublicResponse(envelope) {
  if (!envelope) return null;
  const result = envelope.result;
  return {
    status: envelope.status, question: envelope.question, message: envelope.message,
    query: envelope.query, ...(envelope.query?.language === 'sql' ? { sql: envelope.query.value } : {}),
    ...envelope.analysis, clarify_message: envelope.clarify_message,
    ...(envelope.error_code ? { error_code: envelope.error_code } : {}),
    suggest_refresh: envelope.suggest_refresh, ...envelope.trace,
    ...(typeof envelope.can_pin === 'boolean' ? { can_pin: envelope.can_pin } : {}),
    ...(result ? { result: {
      ...result, rowCount: result.row_count, durationMs: result.duration_ms,
    } } : {}),
  };
}
module.exports = { snapshot, toEnvelope, toPublicResponse, MAX_ITEMS, MAX_SNAPSHOT_BYTES, MAX_RESPONSE_BYTES };
