import { browser } from '$app/environment';
import { page } from '$app/state';
import { publicEnv } from '$lib/env';
import { hostConfig } from '$lib/host-config';
import { guestAwarePath, guestLink, resolveHost } from '$lib/hosts';

export { hostConfig };

/**
 * `$lib/hosts` bound to this deploy's env and the current page (PR D1).
 * Universal.
 */

/** True when this browser page is on the guest host. */
export function onGuestHost(): boolean {
  return browser && resolveHost(new URL(location.href), hostConfig()).kind === 'guest';
}

/**
 * Where a guest page's browser calls go: same origin on the guest host (its
 * web server forwards the guest API paths, so the customer cookie stays on
 * that host), else `PUBLIC_API_BASE` as before.
 */
export function guestApiBase(): string {
  return onGuestHost() ? '' : publicEnv().PUBLIC_API_BASE;
}

/**
 * The href for a guest route path (`/order-online/<slug>/checkout`,
 * `/order/track/<token>`, …) on this page: the short form on the guest host,
 * the path unchanged elsewhere. Read during render or in a handler.
 */
export function storePath(path: string, url: URL = page.url): string {
  return guestAwarePath(path, url, hostConfig());
}

/** An absolute guest link the staff app shows or shares (see `guestLink`). */
export function absoluteGuestLink(path: string): string {
  return guestLink(path, hostConfig(), browser ? location.origin : '');
}
