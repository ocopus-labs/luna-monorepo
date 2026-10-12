import { OLD_FOREIGN_CACHES } from '$lib/pwa/cache-policy';
import type { RequestHandler } from './$types';

/**
 * Kill-switch for the archived frontend's Workbox service worker (pwa-brief
 * §4.1, PWA-01). Browsers that used the old app still have `/sw.js`
 * registered for the whole site. It cached `/api/*` for 30 minutes, which on
 * a shared device can show one user's data to the next now that the API is
 * same-origin. Their update check fetches this script: it activates at once,
 * deletes only the old caches, and unregisters itself. No fetch handler, no
 * forced reload (a POS mid-order keeps its cart). Keep it for at least six
 * months; remove it after 60 days with no hits.
 *
 * The cache list is shared with our own worker (`$lib/pwa/cache-policy`),
 * whose `activate` deletes the same old caches, so the two never disagree.
 */
const SCRIPT = `// /sw.js: retires the archived frontend's Workbox worker (pwa-brief §4.1).
const OLD = ${OLD_FOREIGN_CACHES.toString()};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => OLD.test(k)).map((k) => caches.delete(k)));
    await self.registration.unregister();
  })());
});
`;

let hits = 0;
let last = Date.now();

export const GET: RequestHandler = () => {
  hits += 1;
  if (Date.now() - last >= 3_600_000) {
    console.info(`sw_killswitch_hits=${hits}`);
    hits = 0;
    last = Date.now();
  }
  return new Response(SCRIPT, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache, no-store, must-revalidate',
      'service-worker-allowed': '/',
    },
  });
};
