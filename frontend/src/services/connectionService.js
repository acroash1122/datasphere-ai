import api from './api';

export const createConnection = (data) => api.post('/connections', data);
export const getConnections   = ()     => api.get('/connections');
export const getSchema        = (id)   => api.get(`/connections/${id}/schema`);
