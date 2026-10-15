import { browser, version } from '$app/environment';
import { DEVICE_PLATFORM_LABELS, clientHeaderValue } from '@ocopus/domain/browser';
import {
  browserStorage,
  createBearerTransport,
  deferredBridge,
  detectDevicePlatform,
  detectRuntime,
  indexedDbDeviceKeyStore,
  keystoreStores,
  setSocketAuthProvider,
  webDeviceIdStore,
  webSessionTokenStore,
  type BearerTransport,
  type BearerTransportOptions,
  type DeviceKeyStore,
} from '@ocopus/client-core';
import { publicEnv } from '$lib/env';
import { markClientTooOld } from '$lib/native/client-update.svelte';
import { IS_SPA } from '$lib/platform';
import { guardOfflineWrite } from '$lib/offline/read-only.svelte';
import { observeReachability } from '$lib/offline/reachability.svelte';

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
 * transport. Where its token, device key and device id live depends on the
 * shell, detected at runtime so one SPA artefact serves all of them:
 *
 * - the Android app (Capacitor, NAT-03): the Android Keystore, through the
 *   `@ocopus/capacitor-device` plugin, loaded lazily (`$lib/native/capacitor`);
 *   it also sends `x-ocopus-client: android/<version>`;
 * - the Windows desktop app (Tauri, TAURI-04): Windows Credential Manager for
 *   the token and device id and a non-exportable CNG key, through our own
 *   Rust commands (`$lib/native/tauri`, lazy); it sends
 *   `x-ocopus-client: desktop/<version>`;
 * - a plain browser (a static host): browser storage and a WebCrypto key in
 *   IndexedDB.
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
let keyStore: DeviceKeyStore | null = null;

/**
 * This device's signing key store (the same one the bearer transport signs
 * requests with): the offline outbox signs each command with it at capture
 * (OFF-03b/04, offline-write-brief §3.3). Null in cookie mode.
 */
export function deviceKeyStore(): DeviceKeyStore | null {
  bearerTransport();
  return keyStore;
}

/** An SPA in a plain browser: web storage and a WebCrypto key (TAURI-02). */
function browserOptions(): BearerTransportOptions {
  const areas = browserStorage();
  const platform = detectDevicePlatform(navigator.userAgent);
  return {
    tokens: webSessionTokenStore(areas),
    keys: indexedDbDeviceKeyStore(),
    deviceIds: webDeviceIdStore(areas),
    platform,
    deviceName: `${publicEnv().PUBLIC_APP_NAME} on ${DEVICE_PLATFORM_LABELS[platform]}`,
    appVersion: version.slice(0, 32),
    onClientTooOld: markClientTooOld,
  };
}

/**
 * The Android app (NAT-03): everything in the Android Keystore through the
 * device plugin. The plugin chunk loads on the first request, never in a
 * browser.
 */
function androidOptions(): BearerTransportOptions {
  const native = () => import('$lib/native/capacitor');
  const info = async () => (await native()).appInfo();
  return {
    ...keystoreStores(deferredBridge(async () => (await native()).deviceBridge())),
    platform: 'android',
    // "Luna on Pixel Tablet" in Settings › Devices.
    deviceName: async () => `${publicEnv().PUBLIC_APP_NAME} on ${(await info()).model}`,
    // The installed app's version, not the web bundle's SHA: it is what
    // the store, Settings › Devices and the API's minimum compare.
    appVersion: async () => (await info()).version,
    client: async () => clientHeaderValue('android', (await info()).version),
    onClientTooOld: markClientTooOld,
  };
}

/**
 * The desktop app (TAURI-04): the same bridge shape over Rust commands. The
 * token is handed back only while the app isn't locked with the device PIN.
 */
function desktopOptions(): BearerTransportOptions {
  const native = () => import('$lib/native/tauri');
  const info = async () => (await native()).appInfo();
  return {
    ...keystoreStores(deferredBridge(async () => (await native()).deviceBridge())),
    platform: 'windows',
    // The PC's name stays off the API (device rows hold no personal
    // data); a manager renames the till in Settings › Devices.
    deviceName: `${publicEnv().PUBLIC_APP_NAME} on Windows`,
    appVersion: async () => (await info()).version,
    client: async () => clientHeaderValue('desktop', (await info()).version),
    onClientTooOld: markClientTooOld,
  };
}

/** The page's bearer transport, or null when it uses the session cookie. */
export function bearerTransport(): BearerTransport | null {
  if (transport !== undefined) return transport;
  if (!usesBearer()) {
    transport = null;
    return transport;
  }
  const runtime = detectRuntime();
  const options =
    runtime === 'capacitor-android'
      ? androidOptions()
      : runtime === 'tauri'
        ? desktopOptions()
        : browserOptions();
  keyStore = options.keys;
  const t = createBearerTransport(options);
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
  const raw = base ?? ((input, init) => fetch(input, init));
  // The app builds watch whether the server answers (OFF-04): a till whose
  // Wi-Fi is up but whose internet is down must still go offline.
  const inner = IS_SPA && browser ? observeReachability(raw) : raw;
  // A cold offline start is read only (READ-08): writes never leave the
  // page, whichever client sends them (except the outbox's own sync, which
  // replays commands already captured and signed on this device).
  const guarded = IS_SPA ? guardOfflineWrite(inner) : inner;
  if (t) return t.wrap(guarded);
  return IS_SPA ? guarded : base;
}
