import api from './api';

// ── Connections (API_CONTRACT §3) ─────────────────────────────────────────────
export const getConnections   = ()         => api.get('/connections');
export const createConnection = (data)     => api.post('/connections', data);
// db_password may be omitted → the server keeps the stored one
export const updateConnection = (id, data) => api.put(`/connections/${id}`, data).then(response => {
  window.dispatchEvent(new CustomEvent('datasphere:schema-changed', { detail: { connectionId: id } }));
  return response;
});
export const deleteConnection = (id)       => api.delete(`/connections/${id}`);

// ── Schema ────────────────────────────────────────────────────────────────────
export const getSchema     = (id) => api.get(`/connections/${id}/schema`);
// → { changed, message ('No changes' when the hash matches), last_synced_at, schema_table_count }
export const refreshSchema = (id) => api.post(`/connections/${id}/refresh`).then(response => {
  if (response.data.changed) window.dispatchEvent(new CustomEvent('datasphere:schema-changed', { detail: { connectionId: id } }));
  return response;
});
