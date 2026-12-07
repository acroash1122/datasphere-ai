const themeKey = 'ds-theme';

export function restoreTheme() {
  try {
    if (localStorage.getItem(themeKey) === 'dark') {
      document.documentElement.dataset.theme = 'dark';
    }
  } catch {
    // Light mode is the default when browser storage is unavailable.
  }
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // The current theme still works for this session.
  }
}
