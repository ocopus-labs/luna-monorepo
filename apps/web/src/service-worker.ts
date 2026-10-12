/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { build, files, version } from '$service-worker';
import * as policy from '$lib/pwa/cache-policy';

/**
 * The staff app's service worker (pwa-brief §4.4, PWA-04). SvelteKit's
 * built-in worker, hand-written, no Workbox. It is registered only from the
 * staff shell in production builds (`$lib/pwa/pwa.svelte.ts`).
 *
 * - Precache: hashed build output, icons, favicon and `/offline.html`.
 * - Never intercepted: `/api/**` (auth included), `/socket.io/**`,
 *   `/webhook/**`, `__data.json`, non-GET and cross-origin requests.
 * - Staff navigations go to the network; only a network error gets the
 *   offline page. Guest pages and API navigations (OAuth callbacks) go to
 *   the network only, answered with the preload response so they are never
 *   sent twice. HTML is never stored.
 * - No `skipWaiting()` on install: a new version waits until the user taps
 *   Reload (or a kiosk reaches its reload moment) and the page posts
 *   `SKIP_WAITING`.
 *
 * SvelteKit 3 moves `$service-worker` (§4.10): keep the imports above.
 */
const sw = self as unknown as ServiceWorkerGlobalScope;

const SHELL = policy.shellCacheName(version);
const PRECACHE = policy.precacheList(build, files);
const PRECACHED = new Set(PRECACHE);

/** Look up only in our shell caches: this version's, then N-1. */
async function fromShells(request: Request): Promise<Response | undefined> {
  for (const cacheName of policy.shellLookupOrder(await caches.keys(), SHELL)) {
    const hit = await caches.match(request, { cacheName });
    if (hit) return hit;
  }
  return undefined;
}

sw.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)));
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const doomed = policy.cachesToDelete(await caches.keys(), SHELL);
      await Promise.all(doomed.map((key) => caches.delete(key)));
      await sw.registration.navigationPreload?.enable().catch(() => undefined);
      // Safe: nothing changes for pages already loaded; their chunks stay
      // reachable through the N-1 cache.
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | null)?.type;
  if (type === 'SKIP_WAITING') void sw.skipWaiting();
  // CLEAR_RUNTIME (sign-out, FND-FR-76): there are no runtime data caches to
  // clear; the hook stays so sign-out has one place to call.
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const decision = policy.fetchDecision(
    {
      url: new URL(request.url),
      method: request.method,
      mode: request.mode,
      origin: sw.location.origin,
    },
    PRECACHED,
  );
  if (decision === 'pass') return;

  if (decision === 'precache') {
    event.respondWith(fromShells(request).then((hit) => hit ?? fetch(request)));
    return;
  }

  if (decision === 'immutable') {
    event.respondWith(
      (async () => {
        // A tab on the previous version finds its chunk in N-1.
        const hit = await fromShells(request);
        if (hit) return hit;
        const response = await fetch(request);
        // Content-hashed and immutable, so safe to keep; anything else isn't.
        if (
          policy.shouldStore({
            status: response.status,
            type: response.type,
            redirected: response.redirected,
            contentType: response.headers.get('content-type'),
          })
        ) {
          const copy = response.clone();
          event.waitUntil(caches.open(SHELL).then((cache) => cache.put(request, copy)));
        }
        return response;
      })(),
    );
    return;
  }

  // Navigations. Never stored; the preload response is the network response.
  event.respondWith(
    (async () => {
      try {
        const preloaded = (await event.preloadResponse) as Response | undefined;
        return preloaded ?? (await fetch(request));
      } catch (error) {
        // A 4xx/5xx is a response, not an error: it is shown as is. Only a
        // network failure gets the offline page, and only on staff pages.
        if (decision === 'navigate') {
          const offline = await fromShells(new Request(policy.OFFLINE_URL));
          if (offline) return offline;
        }
        throw error;
      }
    })(),
  );
});
