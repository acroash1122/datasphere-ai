import api from './api';

export const getRecommendations = (connectionId, signal) => api.get(
  `/connections/${encodeURIComponent(connectionId)}/recommendations`,
  { signal, timeout: 16000 },
);
