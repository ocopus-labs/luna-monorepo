import type { Cookies } from '@sveltejs/kit';
import { DEVICE_COOKIES, type BusinessContext } from '@ocopus/client-core';
import type { UiCapabilitySet } from '@ocopus/domain/browser';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { kdsAccess, ordersAccess } from '$lib/server/orders-access';
import { posAccess } from '$lib/server/pos-access';
import { surfaceOf, type LaunchAccess } from '$lib/pwa/launch';

/** What `/launch` may open in this business, from the capability set (pwa-brief §4.2). */
export function launchAccess(context: BusinessContext, set: UiCapabilitySet): LaunchAccess {
  const kds = kdsAccess(set).view;
  const finance = buildShellNav(context, set).groups.find((g) => g.id === 'finance');
  const financeHome = finance?.items.find((i) => i.visibility === 'shown')?.path ?? null;
  return {
    role: context.role,
    pos: posAccess(context, set).sell,
    orders: ordersAccess(context, set).read,
    kds,
    board: kds,
    financeHome,
  };
}

const YEAR = 365 * 24 * 60 * 60;

/**
 * Remember this device's workspace and surface for the installed app's
 * `/launch` (device cookies, `DEVICE_COOKIES`). Called by the tenant layout,
 * which reruns on every tenant navigation. No PII: a business type, slug and
 * a surface name.
 */
export function rememberWorkspace(
  cookies: Cookies,
  business: { type: string; slug: string },
  pathname: string,
): void {
  const base = `/${business.type}/${business.slug}`;
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : '';
  const options = { path: '/', httpOnly: true, sameSite: 'lax', maxAge: YEAR } as const;
  const ws = `${business.type}/${business.slug}`;
  if (cookies.get(DEVICE_COOKIES.lastWorkspace.name) !== ws) {
    cookies.set(DEVICE_COOKIES.lastWorkspace.name, ws, options);
  }
  const surface = surfaceOf(rest);
  if (cookies.get(DEVICE_COOKIES.lastSurface.name) !== surface) {
    cookies.set(DEVICE_COOKIES.lastSurface.name, surface, options);
  }
}
