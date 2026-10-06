/**
 * Theme is a device-scoped preference (`FND-FR-78`): stored under
 * `ocopus:theme`, kept across sign-out, read before first paint by the
 * bootstrap script in `app.html`. Until the storage registry (`FND-FR-75`)
 * lands, this is the only module that touches localStorage.
 */
export const THEME_KEY = 'ocopus:theme';

export function toggleTheme(): void {
  const dark = !document.documentElement.classList.contains('dark');
  document.documentElement.classList.toggle('dark', dark);
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch {
    // Private mode or storage disabled: the toggle still applies for this page.
  }
}
