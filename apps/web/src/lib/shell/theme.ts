/**
 * Theme is a device-scoped preference (`FND-FR-78`): stored under
 * `ocopus:theme`, kept across sign-out, read before first paint by the
 * bootstrap script in `app.html`. No stored value means "follow the system".
 * Until the storage registry (`FND-FR-75`) lands, this is the only module
 * that touches localStorage.
 */
export const THEME_KEY = 'ocopus:theme';

export type ThemeMode = 'system' | 'light' | 'dark';

function systemPrefersDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export function themeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function setThemeMode(mode: ThemeMode): void {
  const dark = mode === 'dark' || (mode === 'system' && systemPrefersDark());
  document.documentElement.classList.toggle('dark', dark);
  try {
    if (mode === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Private mode or storage disabled: the choice still applies for this page.
  }
}

export function toggleTheme(): void {
  setThemeMode(document.documentElement.classList.contains('dark') ? 'light' : 'dark');
}
