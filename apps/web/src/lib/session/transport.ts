import { browser, version } from '$app/environment';
import { DEVICE_PLATFORM_LABELS } from '@ocopus/domain/browser';
import {
  browserStorage,
  createBearerTransport,
  detectDevicePlatform,
  indexedDbDeviceKeyStore,
  setSocketAuthProvider,
  webDeviceIdStore,
  webSessionTokenStore,
  type BearerTransport,
} from '@ocopus/client-core';
import { publicEnv } from '$lib/env';
import { IS_SPA } from '$lib/platform';

/**
 * How this page reaches the API (TAURI-02).
 *
 * The web build (adapter-node) always uses the session cookie: same origin
 * through the proxy, or `PUBLIC_API_BASE` with `credentials: 'include'`.
 * FND-FR-104 holds: no token is ever kept in web storage.
 *
 * The SPA build uses the cookie too when it is served same-origin with the
 * API (a reverse proxy in front of both). When it isn't (the Tauri and
 * Capacitor shells, a static host), cookies can't reach the API, so it uses
 * the TAURI-03 device-bound bearer session through client-core's bearer
 * transport. The token sits in browser storage behind `SessionTokenStore`
 * for now; the native shells swap in their OS keystore store
 * (TODO(TAURI-04, NAT-03)), and the device key behind `DeviceKeyStore`.
 */

/** The API origin the browser calls (`''` = same origin). */
export function browserApiBase(): string {
  return publicEnv().PUBLIC_API_BASE;
}

/** Whether `base` names an origin other than the page's. */
export function isCrossOrigin(base: string, pageOrigin: string): boolean {
  if (!base) return false;
  try {
    return new URL(base).origin !== pageOrigin;
  } catch {
    return false;
  }
}

/** Whether this page authenticates with the device-bound bearer session. */
export function usesBearer(): boolean {
  return IS_SPA && browser && isCrossOrigin(browserApiBase(), location.origin);
}

let transport: BearerTransport | null | undefined;

/** The page's bearer transport, or null when it uses the session cookie. */
export function bearerTransport(): BearerTransport | null {
  if (transport !== undefined) return transport;
  if (!usesBearer()) {
    transport = null;
    return transport;
  }
  const areas = browserStorage();
  const platform = detectDevicePlatform(navigator.userAgent);
  const t = createBearerTransport({
    // TODO(TAURI-04, NAT-03): the shells inject keystore-backed stores here.
    tokens: webSessionTokenStore(areas),
    keys: indexedDbDeviceKeyStore(),
    deviceIds: webDeviceIdStore(areas),
    platform,
    deviceName: `${publicEnv().PUBLIC_APP_NAME} on ${DEVICE_PLATFORM_LABELS[platform]}`,
    appVersion: version.slice(0, 32),
  });
  // Staff sockets authenticate with the same session (token + signature).
  setSocketAuthProvider(async () => {
    const auth = await t.socketAuth();
    return auth ? { ...auth } : null;
  });
  transport = t;
  return transport;
}

/**
 * The `fetch` API clients on this page should use: `base` wrapped by the
 * bearer transport in bearer mode, else `base` itself (undefined = the
 * client's default `fetch`).
 */
export function apiFetch(base?: typeof fetch): typeof fetch | undefined {
  const t = bearerTransport();
  return t ? t.wrap(base ?? ((input, init) => fetch(input, init))) : base;
}
