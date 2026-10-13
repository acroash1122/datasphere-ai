import api, { saveBlob, filenameFromDisposition } from './api';

// Drops empty filters so the query string only carries what the user set.
const clean = (params = {}) =>
  Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v !== null && v !== undefined));

// GET /api/audit → { events, total, page, limit }
export const getAuditEvents = (params) => api.get('/audit', { params: clean(params) });

// GET /api/audit/trace/:traceId → { events } ordered by id ASC
export const getTrace = (traceId) => api.get(`/audit/trace/${traceId}`);

// GET /api/audit/export.csv — fetched through axios so the JWT header is sent,
// then saved as a file.
export async function exportAuditCsv(params) {
  const res = await api.get('/audit/export.csv', { params: clean(params), responseType: 'blob' });
  const fallback = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
  const filename = filenameFromDisposition(res.headers?.['content-disposition'], fallback);
  saveBlob(res.data, filename);
  return filename;
}
