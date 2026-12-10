import { clearStoredSession, sessionStorageForRead } from '../lib/authStorage';
import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
});

// Attach JWT token to every request
api.interceptors.request.use(config => {
  const token = sessionStorageForRead().getItem('ds_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Handle 401 — session expired → back to login.
// Login/register failures are also 401s but must stay on the page so the
// form can show the error, so auth endpoints are excluded.
api.interceptors.response.use(
  response => response,
  error => {
    const url = error.config?.url || '';
    const isAuthCall = url.startsWith('/auth/');
    if (error.response?.status === 401 && !isAuthCall) {
      clearStoredSession();
      if (window.location.pathname !== '/login') window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

// Server errors are always { error: 'message' } (API_CONTRACT §3).
export function errorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (err?.code === 'ECONNABORTED') return 'The request timed out. Please try again.';
  if (typeof err?.response?.data?.error === 'string' && err.response.data.error.trim()) return err.response.data.error;
  // Vite returns an empty 500 when its backend proxy cannot connect. Gateways
  // may return HTML instead of the API's JSON error; neither is a form error.
  if (err?.response?.status >= 500) return 'The server is unavailable. Please check that the backend is running and its database is configured, then try again.';
  if (err?.request && !err.response) return 'Cannot reach the server. Is the backend running?';
  return fallback;
}

// Saves a Blob response as a file (used for CSV exports that need the auth header,
// so a plain <a href> link cannot be used).
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// filename="audit.csv" from a Content-Disposition header, else the fallback.
export function filenameFromDisposition(header, fallback) {
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header || '');
  return match ? decodeURIComponent(match[1]) : fallback;
}

export default api;
