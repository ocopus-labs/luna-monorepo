import type { Cookies } from '@sveltejs/kit';
import { DEVICE_COOKIES } from '@ocopus/client-core';
import { BUSINESS_TYPES } from '@ocopus/domain/browser';
import { surfaceOf } from '$lib/pwa/launch';

const YEAR = 365 * 24 * 60 * 60;
const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const TYPES: readonly string[] = Object.values(BUSINESS_TYPES);

/** The workspace a tenant path is in (`/<type>/<slug>/…`), or null. */
export function tenantFromPath(pathname: string): { type: string; slug: string } | null {
  const [, type, slug] = pathname.split('/');
  if (!type || !slug) return null;
  if (!TYPES.includes(type) || !SLUG.test(slug)) return null;
  return { type, slug };
}

/**
 * Remember this device's workspace and surface for the installed app's
 * `/launch` (device cookies, `DEVICE_COOKIES`). No PII: a business type, slug
 * and a surface name. `/launch` checks the workspace against the signed-in
 * user's own businesses on every use, so a path the user can't open is
 * harmless here.
 *
 * Set from the page request path by `hooks.server.ts` on a full load of a
 * tenant page, and by `POST /launch/remember` after a client navigation
 * (the tenant layout's load is universal since TAURI-02, so it can't set
 * cookies itself).
 */
export function rememberWorkspace(cookies: Cookies, pathname: string): void {
  const tenant = tenantFromPath(pathname);
  if (!tenant) return;
  const base = `/${tenant.type}/${tenant.slug}`;
  const rest = pathname.slice(base.length);
  const options = { path: '/', httpOnly: true, sameSite: 'lax', maxAge: YEAR } as const;
  const ws = `${tenant.type}/${tenant.slug}`;
  if (cookies.get(DEVICE_COOKIES.lastWorkspace.name) !== ws) {
    cookies.set(DEVICE_COOKIES.lastWorkspace.name, ws, options);
  }
  const surface = surfaceOf(rest);
  if (cookies.get(DEVICE_COOKIES.lastSurface.name) !== surface) {
    cookies.set(DEVICE_COOKIES.lastSurface.name, surface, options);
  }
}
