/**
 * The emailed data-export link (compliance PR-4 follow-up). The token is in
 * the URL fragment (`/export-link/<id>#token=…`), which browsers never send
 * to a server, so no proxy, CDN or access log sees it. The public hop page
 * moves it into this tab's sessionStorage and goes to the signed-in page
 * (which may pass through sign-in first); that page sends it in a POST body.
 */
const key = (id: string) => `ocopus:export-token:${id}`;
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;

/** The token in a `#token=…` fragment, or null. */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && TOKEN.test(token) ? token : null;
}

export function stashExportToken(storage: Storage, id: string, token: string): void {
  try {
    storage.setItem(key(id), token);
  } catch {
    // Private mode without storage: the signed-in page says the link is invalid.
  }
}

export function readExportToken(storage: Storage, id: string): string | null {
  try {
    const token = storage.getItem(key(id));
    return token && TOKEN.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function forgetExportToken(storage: Storage, id: string): void {
  try {
    storage.removeItem(key(id));
  } catch {
    // Nothing kept.
  }
}

export const exportPagePath = (id: string) => `/dashboard/privacy/export/${encodeURIComponent(id)}`;
