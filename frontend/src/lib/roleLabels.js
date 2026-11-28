// Presentation only: never use these labels for authorization or API role values.
export const ROLE_LABELS = Object.freeze({ ROLE_ADMIN: 'Administrator', ROLE_EDITOR: 'Analyst', ROLE_VIEWER: 'Viewer' });
export const roleLabel = role => ROLE_LABELS[role] || 'Unknown role';
export const ROLE_OPTIONS = [
  { value: 'ROLE_ADMIN', label: ROLE_LABELS.ROLE_ADMIN, desc: 'Full workspace access' },
  { value: 'ROLE_EDITOR', label: ROLE_LABELS.ROLE_EDITOR, desc: 'AI queries & Saved Insights' },
  { value: 'ROLE_VIEWER', label: ROLE_LABELS.ROLE_VIEWER, desc: 'Schemas & Saved Insights' },
];
