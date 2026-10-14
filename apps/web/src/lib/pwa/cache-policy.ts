/**
 * What the service worker may store and which requests it touches
 * (pwa-brief §4.4, PWA-04). Pure, so the rules are unit-tested; the worker
 * (`src/service-worker.ts`) only wires them to events.
 *
 * Nothing user-specific is ever written to Cache Storage: no HTML, no
 * `__data.json`, no `/api` response, no media. Only content-hashed build
 * assets, the icons and the data-free offline page. This holds by
 * construction: the precache list is fixed at build time, and the one
 * runtime write is a missing `/_app/immutable/` chunk.
 */

/** Our caches, one per deploy: `ocopus-shell-<version>`. */
export const SHELL_PREFIX = 'ocopus-shell-';

/**
 * The archived frontend's Workbox caches (pwa-brief §1.2). The `/sw.js`
 * kill-switch and our worker's `activate` both delete exactly these; never
 * ours. `api-cache` and `sveltekit-data-cache` may hold another user's
 * responses.
 */
export const OLD_FOREIGN_CACHES =
  /^(workbox-|google-fonts-cache$|gstatic-fonts-cache$|sveltekit-data-cache$|api-cache$)/;

/** The offline page (a data-free `+server.ts` route, so it carries the app name). */
export const OFFLINE_URL = '/offline.html';

export function shellCacheName(version: string): string {
  return `${SHELL_PREFIX}${version}`;
}

/**
 * The caches a lookup may read: the current shell, then older shells newest
 * first (after activate that is only N-1). Never any other cache on the
 * origin, so nothing planted beside ours is ever served.
 */
export function shellLookupOrder(keys: readonly string[], current: string): string[] {
  return [current, ...keys.filter((k) => k.startsWith(SHELL_PREFIX) && k !== current).reverse()];
}

/**
 * Whether a network response to a `/_app/immutable/` request may be kept: a
 * plain same-origin 200 that wasn't redirected and isn't a page. A proxy that
 * answered with a sign-in page, a partial response or a redirect is never
 * stored under a chunk's name.
 */
export function shouldStore(res: {
  status: number;
  type: string;
  redirected: boolean;
  contentType: string | null;
}): boolean {
  return (
    res.status === 200 &&
    res.type === 'basic' &&
    !res.redirected &&
    !(res.contentType ?? '').includes('text/html')
  );
}

/**
 * The precache list: the hashed build output (no source maps), the icons,
 * the favicon and the offline page. Fonts are bundled by Vite into
 * `_app/immutable/assets`, so they are part of `build`.
 */
export function precacheList(build: readonly string[], files: readonly string[]): string[] {
  return [
    ...build.filter((p) => !p.endsWith('.map')),
    ...files.filter((p) => /^\/(icons\/[^/]+\.png|favicon\.svg)$/.test(p)),
    OFFLINE_URL,
  ];
}

/**
 * Caches to delete on activate: every old Workbox cache, and every shell
 * cache except the current one and the newest before it (N-1, so a tab still
 * on the previous version can lazy-load its chunks after the switch).
 * `keys` is in creation order, as `caches.keys()` returns it.
 */
export function cachesToDelete(keys: readonly string[], current: string): string[] {
  const shells = keys.filter((k) => k.startsWith(SHELL_PREFIX) && k !== current);
  const previous = shells.at(-1);
  return keys.filter(
    (k) =>
      OLD_FOREIGN_CACHES.test(k) || (k.startsWith(SHELL_PREFIX) && k !== current && k !== previous),
  );
}

/** Sign-out (FND-FR-76 step 6): the page asks the worker to drop runtime caches. */
export const CLEAR_RUNTIME = 'CLEAR_RUNTIME';
/** The worker's answer on the message port once it has (read-layer-brief finding 7). */
export const CLEAR_RUNTIME_DONE = 'CLEAR_RUNTIME_DONE';

/**
 * Runtime caches a sign-out deletes: the read layer's image cache
 * (`ocopus-img-v1`, READ-05) and anything else of ours that isn't the app
 * shell. Never a shell cache: the app must still open after sign-out.
 */
export const RUNTIME_CACHE_PREFIX = 'ocopus-img-';

export function runtimeCachesToClear(keys: readonly string[]): string[] {
  return keys.filter((k) => k.startsWith(RUNTIME_CACHE_PREFIX));
}

/**
 * Pages the worker never answers for, even though they are in scope: guest
 * and public pages (the store, the QR menu, trackers, the order board,
 * invitations). A staff device that opens one gets the network as if no
 * worker existed, and never the staff offline page.
 */
const GUEST_PREFIXES = [
  '/order/',
  '/order-online/',
  '/display/',
  '/waitlist/',
  '/unsubscribe/',
  '/invite/',
];

export type FetchDecision =
  /** Precached build asset, icon or offline page: cache first. */
  | 'precache'
  /** A `/_app/immutable/` file we didn't precache: any cache (N-1), else network, then store. */
  | 'immutable'
  /** A staff page: network (with navigation preload); the offline page on a network error only. */
  | 'navigate'
  /**
   * Network only, never the offline page, never stored: guest and public
   * pages, and navigations to the API (an OAuth callback, a file download).
   * Answered with the navigation preload response, so the browser doesn't
   * send the request a second time (a used OAuth state would fail).
   */
  | 'navigate-network'
  /** Everything else (API, sockets, auth, page data, uploads, the manifest): not intercepted. */
  | 'pass';

export interface FetchInfo {
  readonly url: URL;
  readonly method: string;
  readonly mode: string;
  /** The worker's own origin. */
  readonly origin: string;
}

export function fetchDecision(req: FetchInfo, precached: ReadonlySet<string>): FetchDecision {
  if (req.method !== 'GET' || req.url.origin !== req.origin) return 'pass';
  const path = req.url.pathname;
  if (req.mode === 'navigate') {
    // A navigation to an API or auth URL is the API's response, never ours.
    if (isNeverIntercepted(path) || GUEST_PREFIXES.some((p) => path.startsWith(p))) {
      return 'navigate-network';
    }
    return 'navigate';
  }
  if (isNeverIntercepted(path) || req.url.search.includes('x-sveltekit-invalidated')) return 'pass';
  if (precached.has(path)) return 'precache';
  if (path.startsWith('/_app/immutable/')) return 'immutable';
  return 'pass';
}

/** True NetworkOnly: the browser handles these as if no worker existed. */
const NEVER = [
  // REST, Better Auth (/api/auth) and customer auth (/api/customer-auth).
  /^\/api(?:\/|$)/,
  /^\/socket\.io(?:\/|$)/,
  /^\/webhook(?:\/|$)/,
  // Page data of any route, and the deploy version SvelteKit polls.
  /(?:^|\/)__data\.json$/,
  /^\/_app\/version\.json$/,
];

function isNeverIntercepted(path: string): boolean {
  return NEVER.some((re) => re.test(path));
}
