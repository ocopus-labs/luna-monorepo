import { rememberWorkspace } from '$lib/server/launch';
import type { RequestHandler } from './$types';

/**
 * `POST /launch/remember { path }` (pwa-brief §4.2, TAURI-02): after a client
 * navigation inside a tenant, the browser reports the path so the device
 * cookies `/launch` reads stay current. The tenant layout's load is universal
 * now and can't set cookies; a full page load sets them in `hooks.server.ts`.
 * Only a business type, slug and surface name are stored (no PII), and
 * `/launch` re-checks membership on every use. Not in the SPA build.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
  let path: unknown;
  try {
    path = ((await request.json()) as { path?: unknown } | null)?.path;
  } catch {
    path = null;
  }
  if (typeof path === 'string' && path.length <= 512) rememberWorkspace(cookies, path);
  return new Response(null, { status: 204 });
};
