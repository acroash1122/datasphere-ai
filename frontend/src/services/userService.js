import api from './api';

export const getUsers         = ()           => api.get('/users');
export const createUser       = (data)       => api.post('/users', data);
export const updateUserRole   = (id, role)   => api.patch(`/users/${id}/role`,   { role });
export const updateUserStatus = (id, status) => api.patch(`/users/${id}/status`, { status });
export const deleteUser       = (id)         => api.delete(`/users/${id}`);
