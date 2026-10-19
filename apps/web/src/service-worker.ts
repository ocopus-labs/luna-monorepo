/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
import { base, build, files, version } from '$service-worker';
import { BRAND } from '@ocopus/brand';
import type { PushSubscriptionInput } from '@ocopus/client-core';
import * as policy from '$lib/pwa/cache-policy';
import { createImageCache } from '$lib/pwa/sw-image-cache';
import {
  handleNotificationClick,
  handlePush,
  handleSubscriptionChange,
  type PushWindow,
  type PushWorker,
  type WorkerSubscription,
} from '$lib/pwa/push-handler';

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
 * - Images (read-layer-brief §7.3/§7.4, READ-05): our cloud's preset photos
 *   (menu, logos, floor plans; never avatars) in `ocopus-img-v1`, cache
 *   first, stored only as CORS 200s, pruned by reference (`IMAGE_REFS`, no
 *   size cap), prefetched on request (`PREFETCH_IMAGES`), wiped by
 *   `CLEAR_RUNTIME`. The cloud comes from the registration URL (`?cloud=`).
 * - No `skipWaiting()` on install: a new version waits until the user taps
 *   Reload (or a kiosk reaches its reload moment) and the page posts
 *   `SKIP_WAITING`.
 *
 * - Web Push (pwa-brief §6.6, PUSH-06): `push` always shows a notification
 *   (silent when the business's page is open and focused, which then gets a
 *   `push` message for its own toast); `notificationclick` asks an open page
 *   to `goto()` the deep link, else navigates or opens a window;
 *   `pushsubscriptionchange` re-registers the rotated endpoint.
 *
 * SvelteKit 3 moves `$service-worker` (§4.10): keep the imports above.
 */
const sw = self as unknown as ServiceWorkerGlobalScope;

/**
 * Build files only guest and public pages load (`$lib/pwa/precache-scope`),
 * relative to `/_app/immutable/`, set at build time by
 * `vite-plugins/precache-scope.ts`. Missing: precache every build file.
 */
declare const __OCOPUS_PRECACHE_SKIP__: readonly string[] | undefined;
const SKIP = new Set(
  (typeof __OCOPUS_PRECACHE_SKIP__ === 'undefined' ? [] : __OCOPUS_PRECACHE_SKIP__).map(
    (file) => `${base}/_app/immutable/${file}`,
  ),
);

const SHELL = policy.shellCacheName(version);
const PRECACHE = policy.precacheList(build, files, SKIP);
const PRECACHED = new Set(PRECACHE);
/** Our Cloudinary cloud; null = no image cache on this deploy. */
const CLOUD = policy.cloudFromWorkerUrl(sw.location.href);
const images = createImageCache({ cloud: CLOUD, caches, fetch: (input, init) => fetch(input, init) });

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
  // CLEAR_RUNTIME (sign-out, FND-FR-76): drop the runtime caches (the image
  // cache once READ-05 lands; never the shell), then answer on the port the
  // page is waiting on, so its navigation can't cut the work short
  // (read-layer-brief §7.3, finding 7).
  if (type === policy.CLEAR_RUNTIME) {
    const port = event.ports[0];
    event.waitUntil(
      (async () => {
        try {
          const doomed = policy.runtimeCachesToClear(await caches.keys());
          await Promise.all(doomed.map((key) => caches.delete(key)));
          // The image reference index goes with the images (§9.2).
          await images.clearIndex();
        } finally {
          port?.postMessage({ type: policy.CLEAR_RUNTIME_DONE });
        }
      })(),
    );
  }
  if (type === policy.IMAGE_REFS) {
    event.waitUntil(images.setRefs(event.data as unknown));
  }
  if (type === policy.PREFETCH_IMAGES) {
    const port = event.ports[0];
    const urls = (event.data as { urls?: unknown } | null)?.urls;
    event.waitUntil(
      images
        .prefetch(Array.isArray(urls) ? urls.filter((u): u is string => typeof u === 'string') : [])
        .then((result) => port?.postMessage({ type: policy.PREFETCH_DONE, ...result }))
        .catch(() => port?.postMessage({ type: policy.PREFETCH_DONE, fetched: 0, skipped: 0, failed: 0 })),
    );
  }
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  const decision = policy.fetchDecision(
    {
      url: new URL(request.url),
      method: request.method,
      mode: request.mode,
      origin: sw.location.origin,
      destination: request.destination,
      cloud: CLOUD,
    },
    PRECACHED,
  );
  if (decision === 'pass') return;

  if (decision === 'image') {
    event.respondWith(images.respond(request, (p) => event.waitUntil(p)));
    return;
  }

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

// ── Web Push (pwa-brief §6.6) ───────────────────────────────────────────

/** The app name for the fallback notification ("New alert. Open {app}."). */
const APP_NAME = BRAND.name;

async function windowClients(): Promise<PushWindow[]> {
  const list = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return list.map((c) => ({
    url: c.url,
    focused: c.focused,
    visibilityState: c.visibilityState,
    postMessage: (message: unknown, transfer?: Transferable[]) =>
      c.postMessage(message, transfer ?? []),
    focus: () => c.focus(),
    navigate: (url: string) => c.navigate(url),
  }));
}

const worker: PushWorker = {
  origin: sw.location.origin,
  appName: APP_NAME,
  windows: windowClients,
  showNotification: (title, options) =>
    sw.registration.showNotification(title, options as NotificationOptions),
  openWindow: (url) => sw.clients.openWindow(url),
  setAppBadge: (count) =>
    (navigator as unknown as { setAppBadge?: (n: number) => Promise<void> }).setAppBadge?.(count) ??
    Promise.resolve(),
  clearAppBadge: () =>
    (navigator as unknown as { clearAppBadge?: () => Promise<void> }).clearAppBadge?.() ??
    Promise.resolve(),
  askToNavigate: (client, url, timeoutMs) =>
    new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(false), timeoutMs);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        resolve((event.data as { ok?: boolean } | null)?.ok === true);
      };
      try {
        client.postMessage({ type: 'navigate', url }, [channel.port2]);
      } catch {
        clearTimeout(timer);
        resolve(false);
      }
    }),
};

sw.addEventListener('push', (event) => {
  let raw: unknown;
  try {
    raw = event.data?.json() ?? null;
  } catch {
    raw = null;
  }
  event.waitUntil(handlePush(worker, raw));
});

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(handleNotificationClick(worker, event.notification.data));
});

/** Not in the TS DOM lib yet. */
interface PushSubscriptionChangeEvent extends ExtendableEvent {
  readonly oldSubscription: PushSubscription | null;
  readonly newSubscription: PushSubscription | null;
}

sw.addEventListener('pushsubscriptionchange', ((event: PushSubscriptionChangeEvent) => {
  event.waitUntil(
    handleSubscriptionChange(
      {
        windows: windowClients,
        subscribe: (applicationServerKey) =>
          sw.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }),
        // Same origin with the session cookie (the API behind the web
        // server's proxy). A cross-origin API or an expired session fails
        // here, and the page re-registers on its next start (§6.7).
        // The one hand-built API call in the app: the typed client would add
        // ~95 KB to the worker, which every staff device downloads on each
        // deploy. Same contract type (`UpsertPushSubscriptionDto`).
        put: async (body: Record<string, unknown>) => {
          const input = body as unknown as PushSubscriptionInput;
          // eslint-disable-next-line no-restricted-syntax -- see above
          const response = await fetch('/api/v1/push/subscriptions', {
            method: 'PUT',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input),
          });
          return response.ok;
        },
        userAgent: navigator.userAgent,
      },
      event.oldSubscription as WorkerSubscription | null,
      event.newSubscription as WorkerSubscription | null,
    ).then(() => undefined),
  );
}) as EventListener);
