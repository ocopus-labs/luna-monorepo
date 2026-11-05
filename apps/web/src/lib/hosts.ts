/**
 * Which host a request is on, and the guest URL scheme (PR D1,
 * domains-plan §3.3). Universal: `reroute` (`src/hooks.ts`) runs in the
 * browser too.
 *
 * - **single**: `PUBLIC_GUEST_ORIGIN` is unset (development, the preview).
 *   One origin serves everything at today's paths; nothing here changes
 *   anything.
 * - **guest**: the guest domain (placeholder `luna.menu`). It serves only the
 *   guest pages, at short paths: `/t/<code>` (a printed table code),
 *   `/<slug>` (online menu), `/<slug>/<page>` (checkout, account, and the
 *   customer app's home, menu, …: `GUEST_BUSINESS_PAGES`), `/<slug>/i/<id>`
 *   (a dish), `/<slug>/<table>[/checkout]` (table menu), `/track/<token>`
 *   and the other token links (`/r/`, `/w/`, `/b/`, `/s/`). The app's
 *   own paths (`/order/…`, `/order-online/…`, `/privacy/<slug>`) are served
 *   there too, so links already printed or sent keep working.
 * - **app**: any other host while a guest origin is configured (the staff
 *   app). Guest paths keep working there unless the server's redirect flag
 *   (`GUEST_REDIRECT=on`) sends them to the guest origin.
 *
 * D2 (custom domains, parked) slots in at {@link resolveHost}: an active
 * custom host would resolve to `{ kind: 'guest', slug }` from a cached lookup,
 * and the path scheme drops the slug. Nothing else here needs to change.
 */

import { GUEST_BUSINESS_PAGES, GUEST_RESERVED_SEGMENTS } from '@ocopus/domain/browser';

export type HostKind = 'single' | 'app' | 'guest';

export interface HostConfig {
  /** `PUBLIC_GUEST_ORIGIN`, `''` when unset. */
  readonly guestOrigin: string;
  /** `PUBLIC_APP_ORIGIN`, `''` when unset. */
  readonly appOrigin: string;
}

export interface ResolvedHost {
  readonly kind: HostKind;
}

function hostOf(origin: string): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The host a URL is on. Only the configured guest host is a guest host (no
 * fallback tenant for unknown hosts: a forged Host header just gets the app).
 */
export function resolveHost(url: URL, config: HostConfig): ResolvedHost {
  const guest = hostOf(config.guestOrigin);
  if (!guest) return { kind: 'single' };
  return { kind: url.host.toLowerCase() === guest ? 'guest' : 'app' };
}

/**
 * First path segments that are never a business slug on the guest host
 * (`GUEST_RESERVED_SEGMENTS` in `@ocopus/domain`, consumer-pages-plan v2
 * §5.3): the guest routes' own prefixes, the short links (`/t/`, `/track/`,
 * `/r/`, `/w/`, `/b/`, `/s/`), the customer app (`/account`, `/hub`), the guest
 * pages the host also serves, and SvelteKit's assets. A business whose slug
 * is one of these keeps the long `/order-online/<slug>` form there (new
 * businesses can't get one: the API skips `RESERVED_BUSINESS_SLUGS`).
 */
const RESERVED_SEGMENTS: ReadonlySet<string> = new Set(GUEST_RESERVED_SEGMENTS);

/**
 * Second segments that are a page of the business (`GUEST_BUSINESS_PAGES`):
 * checkout, account, home, order, menu, reviews, book, cart, and `i` (the
 * dish page, `/<slug>/i/<itemId>`). A table with one of these names keeps
 * the long form (new tables can't take one: `TABLE_NUMBER_RESERVED`).
 */
const ONLINE_PAGES: ReadonlySet<string> = new Set(GUEST_BUSINESS_PAGES);

/** The customer hub's route (CX3): `/` on the guest host. */
export const HUB_ROUTE = '/hub';

/** The page word that takes one more segment: `/<slug>/i/<itemId>`. */
const ITEM_PAGE = 'i';

/**
 * Token short links: `/<prefix>/<token>` ↔ the app's route path. The order
 * tracker and the waitlist tracker (CX3) today; the rider link (CX7) and the
 * booking tracker (CX12) once their pages exist on the guest host, and the
 * customer's statement link (RX-69, `/s/<token>`), and an estimate's share
 * link (RX-70, `/e/<token>`).
 */
const TOKEN_LINKS: readonly (readonly [short: string, route: string])[] = [
  ['track', '/order/track'],
  ['r', '/rider'],
  ['w', '/waitlist/track'],
  ['b', '/booking'],
  ['s', '/statement'],
  // RX-70: an estimate's share link (`/e/<token>`).
  ['e', '/estimate'],
];

/**
 * Pages under a token link: `/track/<token>/receipt` (CX4, the printable
 * receipt / tax invoice) ↔ `/order/track/<token>/receipt`.
 */
const TOKEN_SUBPAGES: Readonly<Record<string, readonly string[]>> = {
  track: ['receipt'],
};

function isPlainSegment(segment: string | undefined): segment is string {
  return !!segment && !segment.includes('.') && !RESERVED_SEGMENTS.has(segment);
}

function isPlainValue(segment: string | undefined): segment is string {
  return !!segment && !segment.includes('.');
}

/**
 * Guest host: the internal route path for a short guest path (what `reroute`
 * returns), or null when the path is already a route path or isn't a guest
 * page. Segments stay percent-encoded exactly as they arrived.
 */
export function fromGuestPath(pathname: string): string | null {
  // The guest host's root is the customer hub (CX3), not a business.
  if (pathname === '/') return HUB_ROUTE;
  const parts = pathname.split('/').slice(1);
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  const [first, second, third, ...rest] = parts;
  if (!first) return null;
  for (const [short, route] of TOKEN_LINKS) {
    if (first === short) {
      if (!second || rest.length) return null;
      if (third === undefined) return `${route}/${second}`;
      return TOKEN_SUBPAGES[short]?.includes(third) ? `${route}/${second}/${third}` : null;
    }
  }
  if (!isPlainSegment(first) || rest.length) return null;
  if (second === undefined) return `/order-online/${first}`;
  if (!isPlainValue(second)) return null;
  if (second === ITEM_PAGE) {
    return isPlainValue(third) ? `/order-online/${first}/${ITEM_PAGE}/${third}` : null;
  }
  if (third === undefined) {
    return ONLINE_PAGES.has(second)
      ? `/order-online/${first}/${second}`
      : `/order/${first}/${second}`;
  }
  if (third === 'checkout' && !ONLINE_PAGES.has(second)) {
    return `/order/${first}/${second}/checkout`;
  }
  return null;
}

/** `/order/track/<token>[/receipt]` → `/track/<token>[/receipt]` and the other token links, else null. */
function tokenShortPath(parts: readonly string[]): string | null {
  for (const [prefix, route] of TOKEN_LINKS) {
    const routeParts = route.split('/').slice(1);
    const token = parts[routeParts.length];
    if (!token || !routeParts.every((p, i) => parts[i] === p)) continue;
    if (parts.length === routeParts.length + 1) return `/${prefix}/${token}`;
    const sub = parts[routeParts.length + 1];
    if (parts.length === routeParts.length + 2 && sub && TOKEN_SUBPAGES[prefix]?.includes(sub)) {
      return `/${prefix}/${token}/${sub}`;
    }
  }
  return null;
}

/**
 * The short guest path for one of the app's guest route paths (the reverse
 * of {@link fromGuestPath}), or the path unchanged when it has no short form
 * (a reserved slug, a table called "checkout", anything else). Query and hash
 * are kept.
 */
export function toGuestPath(path: string): string {
  const cut = path.search(/[?#]/);
  const pathname = cut === -1 ? path : path.slice(0, cut);
  const suffix = cut === -1 ? '' : path.slice(cut);
  if (pathname === HUB_ROUTE) return `/${suffix}`;
  const parts = pathname.split('/').slice(1);
  let short = tokenShortPath(parts);
  if (!short && parts[0] === 'order-online' && parts[1] && parts.length <= 4) {
    short = `/${parts.slice(1).join('/')}`;
  } else if (!short && parts[0] === 'order' && parts[1] && parts[2] && parts.length <= 4) {
    short = `/${parts.slice(1).join('/')}`;
  }
  // Only a short path that maps straight back is safe to hand out.
  if (short && fromGuestPath(short) === pathname) return `${short}${suffix}`;
  return path;
}

/**
 * The path to link to for a guest route path on the page at `url`: the short
 * form on the guest host, the route path everywhere else.
 */
export function guestAwarePath(path: string, url: URL, config: HostConfig): string {
  return resolveHost(url, config).kind === 'guest' ? toGuestPath(path) : path;
}

/**
 * An absolute guest link for a guest route path, for the staff app to show
 * or share (Settings › Online ordering, the native shells): on the guest
 * origin when one is configured, else on `PUBLIC_APP_ORIGIN`, else on
 * `pageOrigin` (single-origin mode, unchanged).
 */
export function guestLink(path: string, config: HostConfig, pageOrigin: string): string {
  if (config.guestOrigin) return `${config.guestOrigin}${toGuestPath(path)}`;
  return `${config.appOrigin || pageOrigin}${path}`;
}

/**
 * Route ids the guest host serves: the guest pages (the hub and account
 * included), the short-link route, the public pages a guest can reach from
 * them (maintenance, credits, the privacy notice and request form, the
 * waitlist tracker) and its own app manifest. Everything else (the staff
 * app, sign-in, the board) is a 404 there.
 */
export function guestHostServes(routeId: string | null): boolean {
  if (!routeId) return false;
  if (routeId.startsWith('/(store)/')) return true;
  return (
    routeId === '/(public)/maintenance' ||
    routeId === '/(public)/credits' ||
    routeId === '/(public)/privacy' ||
    routeId === '/(public)/privacy/request' ||
    // The waitlist tracker (CX3): `/w/<token>` from the waitlist SMS/link.
    routeId === '/(public)/waitlist/track/[token]' ||
    // The per-host manifest (CX3): the guest app's on the guest host.
    routeId === '/manifest.webmanifest'
  );
}
