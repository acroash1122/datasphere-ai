import api from './api';
export const getConversations = (page = 1) => api.get('/conversations', { params: { page, limit: 30 } });
export const createConversation = connectionId => api.post('/conversations', { connection_id: connectionId });
export const getConversation = (id, page = 1) => api.get(`/conversations/${id}`, { params: { page, limit: 30 } });
export const renameConversation = (id, title) => api.patch(`/conversations/${id}`, { title });
export const deleteConversation = id => api.delete(`/conversations/${id}`);
export const saveTurnChart = (id, turnId, chartConfig) =>
  api.patch(`/conversations/${id}/turns/${turnId}`, { chart_config: chartConfig });
