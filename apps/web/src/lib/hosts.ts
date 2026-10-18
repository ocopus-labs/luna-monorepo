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
 *   `/<slug>` (online menu), `/<slug>/checkout|account`,
 *   `/<slug>/<table>[/checkout]` (table menu), `/track/<token>`. The app's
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
 * First path segments that are never a business slug on the guest host:
 * the guest routes' own prefixes, the guest pages the host also serves, and
 * SvelteKit's assets. A business whose slug is one of these keeps the long
 * `/order-online/<slug>` form there.
 */
const RESERVED_SEGMENTS = new Set([
  't',
  'track',
  'order',
  'order-online',
  'privacy',
  'maintenance',
  'credits',
  'api',
  '_app',
]);

/** Second segments of the online menu; a table with one of these names keeps the long form. */
const ONLINE_PAGES = new Set(['checkout', 'account']);

function isPlainSegment(segment: string | undefined): segment is string {
  return !!segment && !segment.includes('.') && !RESERVED_SEGMENTS.has(segment);
}

/**
 * Guest host: the internal route path for a short guest path (what `reroute`
 * returns), or null when the path is already a route path or isn't a guest
 * page. Segments stay percent-encoded exactly as they arrived.
 */
export function fromGuestPath(pathname: string): string | null {
  const parts = pathname.split('/').slice(1);
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  const [first, second, third, ...rest] = parts;
  if (!first) return null;
  if (first === 'track' && second && third === undefined) return `/order/track/${second}`;
  if (!isPlainSegment(first) || rest.length) return null;
  if (second === undefined) return `/order-online/${first}`;
  if (second === '' || second.includes('.')) return null;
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
  const parts = pathname.split('/').slice(1);
  let short: string | null = null;
  if (parts[0] === 'order' && parts[1] === 'track' && parts[2] && parts.length === 3) {
    short = `/track/${parts[2]}`;
  } else if (parts[0] === 'order-online' && parts[1] && parts.length <= 3) {
    short = parts.length === 2 ? `/${parts[1]}` : `/${parts[1]}/${parts[2]}`;
  } else if (parts[0] === 'order' && parts[1] && parts[2] && parts.length <= 4) {
    short =
      parts.length === 3 ? `/${parts[1]}/${parts[2]}` : `/${parts[1]}/${parts[2]}/${parts[3]}`;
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
 * Route ids the guest host serves: the guest pages, the short-link route,
 * and the public pages a guest can reach from them (maintenance, credits,
 * the privacy notice and the privacy request form). Everything else (the
 * staff app, sign-in, the board) is a 404 there.
 */
export function guestHostServes(routeId: string | null): boolean {
  if (!routeId) return false;
  if (routeId.startsWith('/(store)/')) return true;
  return (
    routeId === '/(public)/maintenance' ||
    routeId === '/(public)/credits' ||
    routeId === '/(public)/privacy' ||
    routeId === '/(public)/privacy/request'
  );
}
