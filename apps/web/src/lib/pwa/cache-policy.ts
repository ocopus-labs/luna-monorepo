import { IMAGE_CACHE_NAME, cachedImageKey } from '@ocopus/client-core';

/**
 * What the service worker may store and which requests it touches
 * (pwa-brief §4.4, PWA-04). Pure, so the rules are unit-tested; the worker
 * (`src/service-worker.ts`) only wires them to events.
 *
 * Nothing user-specific is ever written to Cache Storage: no HTML, no
 * `__data.json`, no `/api` response. Only content-hashed build assets, the
 * icons, the data-free offline page, and (read-layer-brief §7.3, READ-05,
 * amending pwa-brief §4.4) our Cloudinary cloud's `catalog-images`,
 * `business-logos` and `floor-plans` at preset sizes, in `ocopus-img-v1`,
 * CORS responses only: business-public photos (the storefront serves the
 * same ones), never avatars. The shell holds by construction: the precache
 * list is fixed at build time, and its one runtime write is a missing
 * `/_app/immutable/` chunk.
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
 * `_app/immutable/assets`, so they are part of `build`. `skip` holds the
 * build files only guest and public pages load (`precache-scope.ts`): the
 * worker never serves those pages, so they're fetched (and kept) on use.
 */
export function precacheList(
  build: readonly string[],
  files: readonly string[],
  skip: ReadonlySet<string> = new Set(),
): string[] {
  return [
    ...build.filter((p) => !p.endsWith('.map') && !skip.has(p)),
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
  // Never `ocopus-img-v1`: images survive deploys (read-layer-brief §7.3).
  return keys.filter(
    (k) =>
      OLD_FOREIGN_CACHES.test(k) || (k.startsWith(SHELL_PREFIX) && k !== current && k !== previous),
  );
}

/** The cloud name baked into the worker's registration URL (`?cloud=`). */
export function cloudFromWorkerUrl(href: string): string | null {
  try {
    const cloud = new URL(href).searchParams.get('cloud')?.trim();
    return cloud && /^[a-z0-9_-]{1,64}$/i.test(cloud) ? cloud : null;
  } catch {
    return null;
  }
}

/** The worker script URL for a cloud (none = the plain URL, no image cache). */
export function workerScriptUrl(cloud: string | null | undefined): string {
  const name = cloud?.trim();
  return name ? `/service-worker.js?cloud=${encodeURIComponent(name)}` : '/service-worker.js';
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

/** The image cache (`ocopus-img-v1`): not per deploy, so `activate` never deletes it. */
export const IMAGE_CACHE = IMAGE_CACHE_NAME;

/** The page tells the worker which photos its current data references (§4.9). */
export const IMAGE_REFS = 'IMAGE_REFS';
/** The page asks the worker to fetch menu photos ahead of use (§7.4). */
export const PREFETCH_IMAGES = 'PREFETCH_IMAGES';
/** The worker's answer to a prefetch: how many it fetched, skipped or failed. */
export const PREFETCH_DONE = 'PREFETCH_DONE';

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
  /**
   * One of our cloud's preset photos (READ-05, §7.3): `ocopus-img-v1`, cache
   * first (stale-while-revalidate past `max-age`), stored only as a CORS 200.
   */
  | 'image'
  /** Everything else (API, sockets, auth, page data, uploads, the manifest): not intercepted. */
  | 'pass';

export interface FetchInfo {
  readonly url: URL;
  readonly method: string;
  readonly mode: string;
  /** The worker's own origin. */
  readonly origin: string;
  /** `request.destination` (`image` for an `<img>`). */
  readonly destination?: string;
  /** Our Cloudinary cloud (from the worker's registration URL); empty = no image cache. */
  readonly cloud?: string | null;
}

export function fetchDecision(req: FetchInfo, precached: ReadonlySet<string>): FetchDecision {
  // Before the cross-origin `pass`: our cloud's preset photos, requested as
  // images (an opaque `no-cors` fetch is never stored, so `mode` must be cors).
  if (
    req.method === 'GET' &&
    req.destination === 'image' &&
    req.mode === 'cors' &&
    cachedImageKey(req.url, req.cloud)
  ) {
    return 'image';
  }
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
  // Product analytics (PostHog plan §1.8): straight to the network, never stored.
  /^\/ingest(?:\/|$)/,
  // Page data of any route, and the deploy version SvelteKit polls.
  /(?:^|\/)__data\.json$/,
  /^\/_app\/version\.json$/,
];

function isNeverIntercepted(path: string): boolean {
  return NEVER.some((re) => re.test(path));
}
