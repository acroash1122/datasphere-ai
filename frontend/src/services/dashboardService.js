import api from './api';

export const getDashboards = () => api.get('/dashboards');
export const getDashboard = id => api.get(`/dashboards/${encodeURIComponent(id)}`);
export const createDashboard = data => api.post('/dashboards', data);

export const addDashboardChart = (id, insightId) => api.post(
  `/dashboards/${encodeURIComponent(id)}/charts`, { insight_id: insightId },
);

export const saveDashboardLayout = (id, layout) => api.put(
  `/dashboards/${encodeURIComponent(id)}/layout`, { layout },
);

export const removeDashboardChart = (id, insightId) => api.delete(
  `/dashboards/${encodeURIComponent(id)}/charts/${encodeURIComponent(insightId)}`,
);
