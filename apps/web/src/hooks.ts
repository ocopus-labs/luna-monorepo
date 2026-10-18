import type { Reroute } from '@sveltejs/kit';
import { hostConfig } from '$lib/host-config';
import { fromGuestPath, resolveHost } from '$lib/hosts';
import { IS_SPA } from '$lib/platform';

/**
 * Guest host routing (PR D1, domains-plan §3.3): on the guest domain the
 * short guest paths (`/<slug>`, `/<slug>/<table>`, `/track/<token>`, …) are
 * served by the existing `(store)` routes; the address bar keeps the short
 * path. Every other host, and every path that isn't a short guest path, is
 * routed as before. Runs on the server and in the browser. The staff SPA has
 * no guest pages.
 */
export const reroute: Reroute = ({ url }) => {
  if (IS_SPA) return;
  if (resolveHost(url, hostConfig()).kind !== 'guest') return;
  return fromGuestPath(url.pathname) ?? undefined;
};
