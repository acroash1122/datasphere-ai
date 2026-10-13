import api from './api';

// POST /api/auth/register creates a new workspace; the registrant becomes its Admin.
export const registerUser = (data) => api.post('/auth/register', data);
export const loginUser    = (data) => api.post('/auth/login', data);
