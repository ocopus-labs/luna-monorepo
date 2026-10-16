import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { KioskStatus } from '@ocopus/capacitor-device';
import {
  tauriPrintTransport,
  type BridgeValue,
  type NativeStoreBridge,
  type NativeDeviceBridge,
  type NativeDeviceKeyInfo,
  type NativePrintTransport,
  type OfflineClockStatus,
  type OfflinePinBridge,
  type OfflinePinStatus,
  type OfflineApproverResult,
  type OfflineUnlockResult,
} from '@ocopus/client-core';
import { goto } from '$app/navigation';
import { kioskState, startKiosk, type KioskBridge } from '$lib/device/kiosk.svelte';
import type { HubBridge, HubClientStatus, HubEvent, HubServeStatus } from '$lib/hub/types';
import { resolveDeepLink } from './shell';

/**
 * The Tauri desktop shell's side of the web app (TAURI-04). Loaded only with
 * a dynamic `import()` from code that checked it runs in the desktop app
 * (`detectRuntime() === 'tauri'`), so `@tauri-apps/api` is never in the web
 * build's entry chunks and a plain browser never downloads this chunk.
 *
 * Every call is one of our own Rust commands (`apps/desktop/src-tauri`),
 * granted to the main window only. The session token, device id and PIN
 * live in Windows Credential Manager; the device key is a non-exportable CNG
 * key that only ever returns signatures. Nothing here touches web storage.
 *
 * - the keystore bridge for the bearer transport (`deviceBridge`);
 * - app facts for the `x-ocopus-client: desktop/<version>` header;
 * - `ocopus://` links (pairing, the sign-in callback) and the launch link;
 * - the system-browser sign-in (`openAuthSession`) and its "came back" signal;
 * - the save dialog for downloads; printing; the kiosk; the per-person device
 *   PINs, the app lock and the clock high-water mark (OFF-02c);
 *   start with Windows; app updates.
 */

/** Rust commands reject with `{ code, message }`. */
export interface TauriCommandError {
  code: string;
  message: string;
}

export function commandError(error: unknown): TauriCommandError {
  const e = error as Partial<TauriCommandError> | string | null;
  if (e && typeof e === 'object' && typeof e.code === 'string') {
    return { code: e.code, message: typeof e.message === 'string' ? e.message : '' };
  }
  return { code: 'UNKNOWN', message: typeof e === 'string' ? e : '' };
}

export function deviceBridge(): NativeDeviceBridge {
  return {
    getSessionToken: () => invoke<{ token: string | null }>('session_token_get'),
    setSessionToken: ({ token }) => invoke('session_token_set', { token }),
    clearSessionToken: () => invoke('session_token_clear'),
    getDeviceId: () => invoke<{ deviceId: string | null }>('device_id_get'),
    setDeviceId: ({ deviceId }) => invoke('device_id_set', { deviceId }),
    clearDeviceId: () => invoke('device_id_clear'),
    getDeviceKey: () => invoke<{ key: NativeDeviceKeyInfo | null }>('device_key_get'),
    createDeviceKey: async () => {
      const { key } = await invoke<{ key: NativeDeviceKeyInfo | null }>('device_key_create');
      if (!key) throw new Error('No device key');
      return { key };
    },
    clearDeviceKey: () => invoke('device_key_clear'),
    sign: ({ payload }) => invoke<{ signature: string }>('device_sign', { payload }),
  };
}

/**
 * The local store (OFF-01, read-layer-brief §4.7): `ocopus-store`, SQLCipher
 * in the app's data folder with its key in Windows Credential Manager. Only
 * allow-listed statement ids cross; the SQL lives in Rust.
 */
export function storeBridge(): NativeStoreBridge {
  return {
    open: () => invoke('store_open'),
    run: async (id, params) =>
      (await invoke<{ rows: BridgeValue[][] }>('store_run', { id, params })).rows,
    batch: (steps) => invoke('store_batch', { steps }),
    close: () => invoke('store_close'),
  };
}

export interface DesktopAppInfo {
  platform: 'windows';
  version: string;
  identifier: string;
}

let info: Promise<DesktopAppInfo> | null = null;

/** The installed app's version (not the web bundle's SHA), read once. */
export function appInfo(): Promise<DesktopAppInfo> {
  info ??= invoke<DesktopAppInfo>('app_info').catch((error: unknown) => {
    info = null;
    throw error;
  });
  return info;
}

/** Sign-in through the system browser (TAURI-07): the API's sign-in page only. */
export function openAuthSession(url: string): Promise<void> {
  return invoke('open_auth_url', { url });
}

/** Calls `fn` once, the next time the app window gets focus back. */
export async function onNextResume(fn: () => void): Promise<() => void> {
  let off: (() => void) | null = null;
  let done = false;
  off = await getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (!focused || done) return;
    done = true;
    off?.();
    fn();
  });
  return () => off?.();
}

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.onload = () => {
      const url = String(reader.result ?? '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(blob);
  });
}

/** Save bytes where the person picks (Windows' save dialog, Downloads first). */
export async function saveNativeFile(
  blob: Blob,
  filename: string,
): Promise<{ saved: boolean; filename: string | null }> {
  return invoke('save_file', { filename, data: await base64Of(blob) });
}

export function printTransport(): NativePrintTransport {
  return tauriPrintTransport(invoke);
}

// ── Device PINs, the lock and the clock (OFF-02c) ───────────────────────

/**
 * Each person's device PIN (Argon2id in Credential Manager, checked in Rust),
 * the app lock that holds the session token back, and the clock high-water
 * mark. The PIN crosses once per call; only the outcome comes back.
 */
export function pinBridge(): OfflinePinBridge {
  return {
    status: () => invoke<OfflinePinStatus>('device_pin_status'),
    setSessionUser: (userId) => invoke<OfflinePinStatus>('session_user_set', { userId }),
    setPin: (userId, pin, keep) =>
      invoke<OfflinePinStatus>('device_pin_set', { userId, pin, keep }),
    clearPin: (userId) => invoke<OfflinePinStatus>('device_pin_clear', { userId }),
    unlock: (userId, pin) => invoke<OfflineUnlockResult>('device_pin_unlock', { userId, pin }),
    // OFF-07: a manager's PIN for an approval; the app stays unlocked as before.
    verifyApprover: (userId, pin) =>
      invoke<OfflineApproverResult>('device_pin_verify', { userId, pin }),
    lock: () => invoke<OfflinePinStatus>('app_lock'),
    clock: (serverMs) =>
      invoke<OfflineClockStatus>('offline_clock', {
        serverMs: serverMs === undefined ? null : Math.round(serverMs),
      }),
  };
}

// ── Start with Windows, updates ─────────────────────────────────────────

export const autostart = {
  get: () => invoke<boolean>('autostart_get'),
  set: (enabled: boolean) => invoke<boolean>('autostart_set', { enabled }),
};

export interface DesktopUpdate {
  version: string;
  currentVersion: string;
  notes: string | null;
  date: string | null;
}

export const updates = {
  /** null = up to date. */
  check: () => invoke<DesktopUpdate | null>('update_check'),
  /** Downloads, verifies the signature, installs and restarts the app. */
  install: () => invoke<void>('update_install'),
};

// ── Kiosk ───────────────────────────────────────────────────────────────

/** The kiosk on Windows: full screen, on top, closing blocked (NAT-06 rules). */
export function kioskBridge(): KioskBridge {
  return {
    status: () => invoke<KioskStatus>('kiosk_status'),
    setKeepAwake: (enabled) => invoke('kiosk_set_keep_awake', { enabled }),
    startLockTask: () => invoke<KioskStatus>('kiosk_start'),
    stopLockTask: () => invoke<KioskStatus>('kiosk_stop'),
    setLock: (deviceId, enabled) => invoke<KioskStatus>('kiosk_set_lock', { deviceId, enabled }),
    setBootStart: async (enabled) => {
      await autostart.set(enabled);
      return invoke<KioskStatus>('kiosk_status');
    },
    // Windows has no per-app settings screen to send anyone to.
    openSettings: async () => {},
  };
}

// ── LAN hub (LAN-01) ────────────────────────────────────────────────────

/**
 * The outlet LAN hub (offline-write-brief §10). The hub server, its TLS key
 * (the CNG device key), the pinned-key client and the LAN sockets are all in
 * Rust; the page starts and stops them, reads status and hands an outbox
 * batch to the hub. Only the apps have this: the browser never talks to the hub.
 */
export function hubBridge(): HubBridge {
  return {
    serveStart: (businessId) => invoke<HubServeStatus>('hub_serve_start', { businessId }),
    serveStop: () => invoke<void>('hub_serve_stop'),
    serveStatus: () => invoke<HubServeStatus | null>('hub_serve_status'),
    clientStart: (businessId) => invoke<HubClientStatus>('hub_client_start', { businessId }),
    clientStop: () => invoke<void>('hub_client_stop'),
    clientStatus: () => invoke<HubClientStatus>('hub_client_status'),
    send: (body) => invoke<{ status: number; body: string }>('hub_client_send', { body }),
    setAddress: (businessId, address) =>
      invoke<void>('hub_client_set_address', { businessId, address }),
    label: (day) => invoke<string | null>('hub_client_label', { day }),
    read: (since) =>
      invoke<{ status: number; body: string }>('hub_client_read', { since: since ?? null }),
    onEvent: (handler) => listen<HubEvent>('ocopus://hub-event', (event) => handler(event.payload)),
    onStatus: (handler) =>
      listen<HubClientStatus>('ocopus://hub-status', (event) => handler(event.payload)),
  };
}

// ── Shell start ─────────────────────────────────────────────────────────

async function openLink(url: string): Promise<void> {
  const action = resolveDeepLink(url);
  if (action.kind === 'navigate') await goto(action.path);
  else if (action.kind === 'auth-callback') {
    // The system-browser sign-in came back: the one-time code goes straight
    // to the pending sign-in, never into the history.
    const google = await import('$lib/auth/native-google');
    await google.completeNativeSignIn(action);
  }
}

let started = false;

/** Wire the shell once per page load. */
export async function startTauriShell(): Promise<void> {
  if (started) return;
  started = true;
  startKiosk(kioskBridge());
  await getCurrentWindow()
    .onFocusChanged(({ payload }) => {
      if (payload) void kioskState.refresh().catch(() => undefined);
    })
    .catch(() => undefined);
  await listen<string[]>('ocopus://deep-link', (event) => {
    for (const url of event.payload) void openLink(url);
  });
  // The link the app was launched with (handed out once by the Rust side).
  const launch = await invoke<string[]>('deep_link_launch').catch(() => []);
  for (const url of launch) await openLink(url);
}
