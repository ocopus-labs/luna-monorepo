import { buildGuestManifest, buildManifest } from '$lib/pwa/manifest';
import { publicEnv } from '$lib/env';
import { hostConfig } from '$lib/host-config';
import { resolveHost } from '$lib/hosts';
import type { RequestHandler } from './$types';

/**
 * The web app manifest, per host (pwa-brief §4.2, PWA-03; CX3 / D3). A
 * route, not a static file, so `PUBLIC_APP_NAME` is read at runtime and the
 * headers are ours: `no-cache` (D-A11) so a renamed app reaches installed
 * copies. On the guest host it is the guest app's (the customer hub, linked
 * from the guest pages there); everywhere else the staff app's, linked only
 * from staff pages and the login page.
 */
export const GET: RequestHandler = ({ url }) => {
  const name = publicEnv().PUBLIC_APP_NAME;
  const guest = resolveHost(url, hostConfig()).kind === 'guest';
  return new Response(JSON.stringify(guest ? buildGuestManifest(name) : buildManifest(name)), {
    headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'no-cache',
      // One URL, two documents: never let a shared cache cross hosts.
      vary: 'host',
    },
  });
};
