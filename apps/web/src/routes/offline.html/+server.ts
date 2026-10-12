import { publicEnv } from '$lib/env';
import { offlinePage } from '$lib/pwa/offline-page';
import type { RequestHandler } from './$types';

/**
 * The offline fallback (pwa-brief §4.7, PWA-06). Precached by the service
 * worker at install and shown only when a staff navigation fails at the
 * network layer. A route rather than a file in `static/` so it carries
 * `PUBLIC_APP_NAME`; it holds no user or business data, so it is safe to
 * store.
 */
export const GET: RequestHandler = () =>
  new Response(offlinePage(publicEnv().PUBLIC_APP_NAME), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
    },
  });
