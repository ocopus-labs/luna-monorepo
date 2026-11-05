/**
 * The per-build overrides merged over tauri.conf.json (TAURI-04). Pure, so
 * `test/config.test.ts` checks the CSP and the updater wiring.
 */

/** The updater feed on our API (BE-TAURI-05); Tauri fills the placeholders. */
export const UPDATE_PATH = '/api/v1/desktop/updates/{{target}}/{{arch}}/{{current_version}}';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * `PUBLIC_API_BASE` → its origin. https anywhere; http only for a local API
 * (a dev run against localhost). Empty is an error when required: the
 * desktop app's origin (`https://tauri.localhost`) is never the API's.
 */
export function parseApiOrigin(raw, { required = true } = {}) {
  const value = (raw ?? '').trim();
  if (!value) {
    if (required) throw new Error('PUBLIC_API_BASE must be the API origin (https://api.<domain>).');
    return '';
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`PUBLIC_API_BASE is not a URL: "${value}"`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    throw new Error('PUBLIC_API_BASE must be https (http only for localhost).');
  }
  return url.origin;
}

/** The socket origin for an API origin (`https:` → `wss:`). */
export function socketOrigin(origin) {
  return new URL(origin).origin.replace(/^http/, 'ws');
}

/**
 * The product analytics origin the app sends to (PostHog plan §1.8), from
 * `PUBLIC_POSTHOG_KEY` and `PUBLIC_POSTHOG_HOST`: '' without a key; with one,
 * the host must be an absolute https origin (the app has no `/ingest`).
 */
export function parsePosthogOrigin(key, host) {
  if (!(key ?? '').trim()) return '';
  const value = (host ?? '').trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_POSTHOG_HOST must be an https origin when PUBLIC_POSTHOG_KEY is set.');
  }
  if (url.protocol !== 'https:' || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error(
      'PUBLIC_POSTHOG_HOST must be an https origin (no path) when PUBLIC_POSTHOG_KEY is set.',
    );
  }
  return url.origin;
}

/**
 * Mapbox GL JS's origins (maps-plan MAP-1): styles, vector tiles, fonts and
 * sprites from the API host, its event endpoint. MAP-2's place search
 * (Search Box, `/search/searchbox/v1`) and reverse geocode (Geocoding v6,
 * `/search/geocode/v6`) are on the same API host, so nothing more is needed. Static previews and the
 * Leaflet raster tiles are images (`img-src` already allows https); its
 * worker is a blob (`worker-src 'self' blob:`).
 */
export const MAPBOX_ORIGINS = ['https://api.mapbox.com', 'https://events.mapbox.com'];

/**
 * `connect-src`: the app's own assets, Tauri's IPC, the API (HTTP and
 * Socket.IO), only when analytics is keyed the PostHog origin, and only when
 * the SPA was built with a Mapbox token the Mapbox origins. No wildcard, no
 * other origin.
 */
export function connectSrc(origin, posthogOrigin = '', mapbox = false) {
  const parts = ["'self'", 'ipc:', 'http://ipc.localhost'];
  if (origin) parts.push(origin, socketOrigin(origin));
  if (posthogOrigin) parts.push(posthogOrigin);
  if (mapbox) parts.push(...MAPBOX_ORIGINS);
  return parts.join(' ');
}

export function desktopConfig({
  apiOrigin,
  posthogOrigin = '',
  mapbox = false,
  updaterPubkey,
  signUpdaterArtifacts,
  signCommand,
}) {
  const config = {
    app: { security: { csp: { 'connect-src': connectSrc(apiOrigin, posthogOrigin, mapbox) } } },
    bundle: { createUpdaterArtifacts: !!signUpdaterArtifacts },
    plugins: { updater: {} },
  };
  if (apiOrigin) {
    config.plugins.updater.endpoints = [`${apiOrigin}${UPDATE_PATH}`];
    if (apiOrigin.startsWith('http:')) {
      // A local API only (parseApiOrigin refuses any other http origin).
      config.plugins.updater.dangerousInsecureTransportProtocol = true;
    }
  }
  const pubkey = (updaterPubkey ?? '').trim();
  if (pubkey) config.plugins.updater.pubkey = pubkey;
  const sign = (signCommand ?? '').trim();
  if (sign) config.bundle.windows = { signCommand: sign };
  return config;
}
