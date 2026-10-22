/**
 * Response headers for the service worker script (pwa-brief §4.8, D-A11).
 * Shared by the `vite preview` plugin (`vite.config.ts`) and the `node build`
 * wrapper (`server.js`), because adapter-node serves static files before
 * SvelteKit's `handle` runs. `no-cache` makes every update check revalidate;
 * a CDN must bypass these paths too (Cloudflare cache rule, see the runbook).
 *
 * @param {string | undefined} url the request URL (path and query)
 * @param {(name: string, value: string) => void} set
 */
export function swHeaders(url, set) {
  const path = (url ?? '').split('?')[0];
  // The guest notifications worker (CX10, `static/guest-sw.js`) too.
  if (path !== '/service-worker.js' && path !== '/guest-sw.js') return;
  set('cache-control', 'no-cache');
  set('service-worker-allowed', '/');
}
