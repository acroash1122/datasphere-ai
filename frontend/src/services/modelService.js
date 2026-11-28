import api from './api';
export const getModelStatus = () => api.get('/ai/status', { timeout: 7000 });
