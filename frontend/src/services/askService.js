import api from './api';

// Server worst case: up to 180 s waiting for the AI service + up to 30 s of
// read-only execution (+ 5 s pg backstop). The client allows a little more so
// the server's own timeout / error message wins over a generic client timeout.
export const ASK_TIMEOUT_MS = 220_000;

// POST /api/ask → full pipeline response (trace_id, status, sql, validation, result, …)
export const ask = ({ question, connection_id, conversation_id, client_request_id }) =>
  api.post('/ask', { question, connection_id,
    ...(conversation_id ? { conversation_id, client_request_id } : {}),
  }, { timeout: ASK_TIMEOUT_MS });

// Re-runs the approved SQL stored for a trace. No body: the server never
// executes SQL sent by the client.
export const rerunQuery = (traceId) => api.post(`/queries/${traceId}/rerun`);
