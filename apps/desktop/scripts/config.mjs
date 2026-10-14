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
 * `connect-src`: the app's own assets, Tauri's IPC, and the API (HTTP and
 * Socket.IO) only. No wildcard, no other origin.
 */
export function connectSrc(origin) {
  const parts = ["'self'", 'ipc:', 'http://ipc.localhost'];
  if (origin) parts.push(origin, socketOrigin(origin));
  return parts.join(' ');
}

export function desktopConfig({ apiOrigin, updaterPubkey, signUpdaterArtifacts, signCommand }) {
  const config = {
    app: { security: { csp: { 'connect-src': connectSrc(apiOrigin) } } },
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
