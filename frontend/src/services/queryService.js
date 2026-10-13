import api from './api';

export const runQuery = (data) => api.post('/query/run', data);
