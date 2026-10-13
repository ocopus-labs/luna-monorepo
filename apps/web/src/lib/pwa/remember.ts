import { surfaceOf } from './launch';

/**
 * Client side of the `/launch` device cookies (pwa-brief §4.2, TAURI-02).
 * A full load of a tenant page sets them on the server (`hooks.server.ts`);
 * after a client navigation the tenant layout reports the new path to
 * `POST /launch/remember`, but only when the workspace or surface changed, so
 * moving around inside one surface sends nothing. The SPA build has no web
 * server and skips this (the native shells remember their own mode).
 */

let last: string | null = null;

/** The `<workspace>|<surface>` key a tenant path maps to. */
export function workspaceKey(pathname: string): string | null {
  const [, type, slug] = pathname.split('/');
  if (!type || !slug) return null;
  return `${type}/${slug}|${surfaceOf(pathname.slice(type.length + slug.length + 2))}`;
}

/** Note what the server already stored for this page (the first, SSR'd load). */
export function seedRememberedWorkspace(pathname: string): void {
  last = workspaceKey(pathname);
}

/** Report a client navigation's path if its workspace or surface changed. */
export function rememberWorkspaceAfterNavigation(
  pathname: string,
  send: (path: string) => Promise<unknown> = (path) =>
    fetch('/launch/remember', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path }),
      keepalive: true,
    }),
): void {
  const key = workspaceKey(pathname);
  if (!key || key === last) return;
  last = key;
  void send(pathname).catch(() => {
    // A hint only; the next navigation tries again.
    last = null;
  });
}
