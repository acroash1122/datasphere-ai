import api from './api';

// Node waits up to 90 s for the AI service; the client allows a little more
// so the server's own timeout message wins over a generic client timeout.
export const ASK_TIMEOUT_MS = 95_000;

// POST /api/ask → full pipeline response (trace_id, status, sql, validation, result, …)
export const ask = ({ question, connection_id }) =>
  api.post('/ask', { question, connection_id }, { timeout: ASK_TIMEOUT_MS });

// Re-runs the approved SQL stored for a trace. No body: the server never
// executes SQL sent by the client.
export const rerunQuery = (traceId) => api.post(`/queries/${traceId}/rerun`);
