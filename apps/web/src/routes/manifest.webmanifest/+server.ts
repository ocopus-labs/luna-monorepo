import { buildManifest } from '$lib/pwa/manifest';
import { publicEnv } from '$lib/env';
import type { RequestHandler } from './$types';

/**
 * The staff web app manifest (pwa-brief §4.2, PWA-03). A route, not a static
 * file, so `PUBLIC_APP_NAME` is read at runtime and the headers are ours:
 * `no-cache` (D-A11) so a renamed app reaches installed copies. Linked only
 * from staff pages and the login page.
 */
export const GET: RequestHandler = () =>
  new Response(JSON.stringify(buildManifest(publicEnv().PUBLIC_APP_NAME)), {
    headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'no-cache',
    },
  });
