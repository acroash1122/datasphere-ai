import api from './api';
export const getInvitations = (page = 1) => api.get('/invitations', { params: { page, limit: 30 } });
export const inviteUser = data => api.post('/invitations', data, { timeout: 60000 });
export const resendInvitation = id => api.post(`/invitations/${id}/resend`, {}, { timeout: 60000 });
export const revokeInvitation = id => api.post(`/invitations/${id}/revoke`);
export const inspectInvitation = token => api.post('/auth/invitations/inspect', { token });
export const acceptInvitation = (token, password) => api.post('/auth/invitations/accept', { token, password });
