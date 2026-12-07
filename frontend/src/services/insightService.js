import api from './api';

export const getInsights   = ()   => api.get('/insights');
export const getInsight    = (id) => api.get(`/insights/${id}`);
// { title, trace_id, chart_config } — never result rows
export const createInsight = (data) => api.post('/insights', data);
export const deleteInsight = (id) => api.delete(`/insights/${id}`);
export const shareInsightToSlack = (id) =>
  api.post(`/insights/${encodeURIComponent(id)}/share/slack`);
