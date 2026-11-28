// ── Shared helpers for the page tests (not a test file itself) ───────────────
import { render } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthProvider } from '../context/AuthContext';
import App from '../App';

// Opt into the React Router v7 behaviour so tests don't print future-flag notices
export const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

export const USERS = {
  admin:  { id: 'u-admin',  name: 'Ayesha Admin',  email: 'admin@acme.test',  role: 'ROLE_ADMIN',  workspace_id: 'ws-1', workspace_name: 'Acme Workspace' },
  editor: { id: 'u-editor', name: 'Eli Editor',    email: 'editor@acme.test', role: 'ROLE_EDITOR', workspace_id: 'ws-1', workspace_name: 'Acme Workspace' },
  viewer: { id: 'u-viewer', name: 'Vera Viewer',   email: 'viewer@acme.test', role: 'ROLE_VIEWER', workspace_id: 'ws-1', workspace_name: 'Acme Workspace' },
};

// Unsigned JWT-shaped token with a future exp (AuthContext only reads exp)
export function fakeToken(expSecondsFromNow = 3600) {
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expSecondsFromNow }));
  return `eyJhbGciOiJub25lIn0.${payload}.sig`;
}

export function signIn(role, expSecondsFromNow) {
  localStorage.setItem('ds_token', fakeToken(expSecondsFromNow));
  localStorage.setItem('ds_user', JSON.stringify(USERS[role]));
}

export function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
}

// Whole app (routes + guards + sidebar) at `path`
export function renderApp(path, extra = null) {
  return render(
    <MemoryRouter initialEntries={[path]} future={ROUTER_FUTURE}>
      <AuthProvider>
        <App />
        <LocationProbe />
        {extra}
      </AuthProvider>
    </MemoryRouter>,
  );
}

// One page mounted at `route` (e.g. '/insights/:id'), visited at `path`
export function renderPage(element, { route = '/', path = '/' } = {}) {
  return render(
    <MemoryRouter initialEntries={[path]} future={ROUTER_FUTURE}>
      <AuthProvider>
        <Routes>
          <Route path={route} element={element} />
          <Route path="*" element={null} />
        </Routes>
        <LocationProbe />
      </AuthProvider>
    </MemoryRouter>,
  );
}

// axios-style response (use with mockResolvedValue)
export const res = data => ({ data });
// axios-style error with a JSON body (use with mockRejectedValue)
export const apiError = (status, error) =>
  Object.assign(new Error(error), { response: { status, data: { error } } });
