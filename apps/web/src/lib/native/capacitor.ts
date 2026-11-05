import { App } from '@capacitor/app';
import { OcopusDevice, type AppInfo, type SavedFile } from '@ocopus/capacitor-device';
import { kioskState, startKiosk, type KioskBridge } from '$lib/device/kiosk.svelte';
import type { NativeDeviceBridge, OfflinePinBridge } from '@ocopus/client-core';
import { goto } from '$app/navigation';
import { setLocateGate, type LocateFailure } from '@ocopus/ui/maps/locate';
import { nativePermission } from './permission-prompt.svelte';
import {
  SVELTEKIT_HISTORY_INDEX,
  backAction,
  cssColorToHex,
  hasInAppHistory,
  resolveDeepLink,
} from './shell';

/**
 * The Capacitor shell's side of the web app (NAT-03). Loaded only with a
 * dynamic `import()` from code that has checked it runs in the Android app
 * (`detectRuntime() === 'capacitor-android'`), so neither Capacitor nor the
 * plugin is in the web build's entry chunks, and a plain browser never
 * downloads this chunk.
 *
 * What it does:
 * - the keystore bridge for the bearer transport's stores (`deviceBridge`);
 * - app/WebView facts for the device name and the `x-ocopus-client` header;
 * - the hardware back button (SvelteKit history; close an open dialog first;
 *   leave the app from a root screen);
 * - App Links (`appUrlOpen` and the link the app was launched with);
 * - status/navigation bar colours that follow the page's theme.
 *
 * - push (NAT-02): notification channels and the tap / foreground listeners
 *   (`./push`, its own lazy chunk), started before the launch URL is read so
 *   a tap that launched the app is delivered.
 *
 * - kiosk (NAT-06): keep awake, pinning / lock task, start on boot, through
 *   `kioskBridge()`; the rules and state live in `$lib/device/kiosk*`. The
 *   back button never leaves the app while the kiosk holds it.
 *
 * Printing (NAT-05) is its own lazy chunk (`./print`, through
 * `$lib/print/device-printing.svelte`). Device modes (NAT-04) live in
 * `$lib/device`: they need no native code.
 */

/**
 * A plain object over the plugin. Never hand the Capacitor plugin proxy
 * itself through a promise: awaiting it calls `.then` on the proxy, which
 * Capacitor treats as a native method call ("then" not implemented).
 */
export function deviceBridge(): NativeDeviceBridge {
  return {
    getSessionToken: () => OcopusDevice.getSessionToken(),
    setSessionToken: (o) => OcopusDevice.setSessionToken(o),
    clearSessionToken: () => OcopusDevice.clearSessionToken(),
    getDeviceId: () => OcopusDevice.getDeviceId(),
    setDeviceId: (o) => OcopusDevice.setDeviceId(o),
    clearDeviceId: () => OcopusDevice.clearDeviceId(),
    getDeviceKey: () => OcopusDevice.getDeviceKey(),
    createDeviceKey: () => OcopusDevice.createDeviceKey(),
    clearDeviceKey: () => OcopusDevice.clearDeviceKey(),
    sign: (o) => OcopusDevice.sign(o),
    signRequest: (o) => OcopusDevice.signRequest(o),
  };
}

/**
 * Each person's device PIN, the app lock and the clock high-water mark
 * (OFF-02c): Argon2id and the Keystore-sealed store live in the plugin's
 * `OfflineVault`; JS only gets outcomes. A plain object, as above.
 */
export function pinBridge(): OfflinePinBridge {
  return {
    status: () => OcopusDevice.offlineStatus(),
    setSessionUser: (userId) => OcopusDevice.offlineSessionUser({ userId }),
    setPin: (userId, pin, keep) => OcopusDevice.offlinePinSet({ userId, pin, keep }),
    clearPin: (userId) => OcopusDevice.offlinePinClear({ userId }),
    unlock: (userId, pin) => OcopusDevice.offlineUnlock({ userId, pin }),
    verifyApprover: (userId, pin) => OcopusDevice.offlineVerifyApprover({ userId, pin }),
    lock: () => OcopusDevice.offlineLock(),
    clock: (serverMs) =>
      OcopusDevice.offlineClock(serverMs === undefined ? {} : { serverMs: Math.round(serverMs) }),
  };
}

/** The plugin's kiosk methods as a plain object (same reason as `deviceBridge`). */
export function kioskBridge(): KioskBridge {
  return {
    status: () => OcopusDevice.kioskStatus(),
    setKeepAwake: (enabled) => OcopusDevice.setKeepAwake({ enabled }),
    startLockTask: () => OcopusDevice.startLockTask(),
    stopLockTask: () => OcopusDevice.stopLockTask(),
    setLock: (deviceId, enabled) => OcopusDevice.setKioskLock({ deviceId, enabled }),
    setBootStart: (enabled) => OcopusDevice.setBootStart({ enabled }),
    openSettings: (screen) => OcopusDevice.openKioskSettings({ screen }),
  };
}

/**
 * The system biometric / screen-lock prompt and the app's background
 * lifecycle, for Owner home's re-lock and the approval re-auth (NAT-08).
 * Rejections carry the plugin's `code` (`BIOMETRIC_CANCELLED`, …).
 */
export interface OwnerLockBridge {
  available(): Promise<boolean>;
  authenticate(title: string, subtitle?: string): Promise<void>;
  /** Calls `fn` when the app goes to the background; returns the unsubscribe. */
  onPause(fn: () => void): Promise<() => void>;
  onResume(fn: () => void): Promise<() => void>;
}

export function ownerLockBridge(): OwnerLockBridge {
  return {
    available: () => OcopusDevice.biometricStatus().then((s) => s.available),
    authenticate: (title, subtitle) => OcopusDevice.authenticate({ title, subtitle }),
    onPause: async (fn) => {
      const handle = await App.addListener('pause', fn);
      return () => void handle.remove();
    },
    onResume: async (fn) => {
      const handle = await App.addListener('resume', fn);
      return () => void handle.remove();
    },
  };
}

let info: Promise<AppInfo> | null = null;

/** The installed app's facts (version, model, WebView), read once. */
export function appInfo(): Promise<AppInfo> {
  info ??= OcopusDevice.getInfo().catch((error: unknown) => {
    info = null;
    throw error;
  });
  return info;
}

/** The store listing, for the "update the app" screen (426). */
export function openStoreListing(): Promise<void> {
  return OcopusDevice.openStoreListing();
}

/** Sign-in through the system browser (TAURI-07): a Custom Tab over the app. */
export function openAuthSession(url: string): Promise<void> {
  return OcopusDevice.openAuthSession({ url });
}

/** Calls `fn` once, the next time the app comes back to the foreground. */
export async function onNextResume(fn: () => void): Promise<() => void> {
  const handle = await App.addListener('resume', () => {
    void handle.remove();
    fn();
  });
  return () => void handle.remove();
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

/** Save downloaded bytes as a file (Downloads on Android 10+, else the share sheet). */
export async function saveNativeFile(blob: Blob, filename: string): Promise<SavedFile> {
  return OcopusDevice.saveFile({
    filename,
    mimeType: blob.type.split(';')[0] || 'application/octet-stream',
    data: await base64Of(blob),
  });
}

const OVERLAY_SELECTOR = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join(', ');

function closeTopOverlay(): void {
  // Bits UI dialogs, sheets and menus close on Escape (their escape layer
  // listens on the document), so the back button does what Escape does.
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function openLink(url: string): Promise<void> {
  const action = resolveDeepLink(url);
  if (action.kind === 'navigate') await goto(action.path);
  else if (action.kind === 'auth-callback') {
    // The system-browser sign-in came back (TAURI-07): never navigated, the
    // one-time code goes straight to the pending sign-in.
    const google = await import('$lib/auth/native-google');
    await google.completeNativeSignIn(action);
  }
}

let barsKey = '';

/** Paint the bar areas the page's background, with icons that contrast. */
async function syncSystemBars(): Promise<void> {
  const root = document.documentElement;
  const dark = root.classList.contains('dark');
  const background =
    getComputedStyle(document.body).backgroundColor || getComputedStyle(root).backgroundColor;
  const color = cssColorToHex(background) ?? (dark ? '#151719' : '#fafaf7');
  const key = `${color}:${dark}`;
  if (key === barsKey) return;
  barsKey = key;
  await OcopusDevice.setSystemBarsTheme({ color, dark });
}

/** The app's step before a page asks for the device location. */
async function locationGate(): Promise<LocateFailure | null> {
  const answer = await nativePermission('location');
  const failures: Record<typeof answer, LocateFailure | null> = {
    granted: null,
    off: 'unavailable',
    unavailable: 'unsupported',
    denied: 'not-allowed',
  };
  return failures[answer];
}

let started = false;

const BOOT_INDEX_KEY = 'ocopus:native-boot-history-index';
const LAUNCH_URL_KEY = 'ocopus:native-launch-url-opened';

/**
 * The SvelteKit history index the app session started on, kept in
 * sessionStorage so a full reload of a deep route doesn't forget the pages
 * behind it. A fresh app launch is a new session.
 */
function bootHistoryIndex(): number | null {
  const current = (history.state as Record<string, unknown> | null)?.[SVELTEKIT_HISTORY_INDEX];
  const stored = Number(sessionStorage.getItem(BOOT_INDEX_KEY));
  if (Number.isFinite(stored) && stored > 0) return stored;
  if (typeof current !== 'number') return null;
  sessionStorage.setItem(BOOT_INDEX_KEY, String(current));
  return current;
}

/** Wire the shell once per page load. */
export async function startCapacitorShell(): Promise<void> {
  if (started) return;
  started = true;
  const bootIndex = bootHistoryIndex();

  await App.addListener('backButton', ({ canGoBack }) => {
    const action = backAction({
      pathname: location.pathname,
      canGoBack: canGoBack || hasInAppHistory(history.state, bootIndex),
      overlayOpen: !!document.querySelector(OVERLAY_SELECTOR),
      kiosk: kioskState.holdsApp,
    });
    if (action === 'close-overlay') closeTopOverlay();
    else if (action === 'history-back') history.back();
    else if (action === 'exit') void App.exitApp();
  });

  // Kiosk (NAT-06): apply this device's plan now and whenever it changes,
  // and again when the app comes back (a reboot launch, an OS unpin).
  startKiosk(kioskBridge());
  await App.addListener('resume', () => void kioskState.refresh(true));

  // "Use my location" (MAP-2 pickers): say why, then ask Android, before the
  // WebView's geolocation request (which LunaChromeClient then allows).
  setLocateGate(locationGate);

  // Not awaited (perf plan §2.6.12): push setup never holds up the shell.
  void import('./push').then((push) => push.startNativePush()).catch(() => undefined);

  await App.addListener('appUrlOpen', ({ url }) => void openLink(url));
  // The link the app was launched with, once per app session: getLaunchUrl
  // keeps returning it, so without this every full reload (the kiosk's daily
  // 04:00 reload, NAT-06) would jump back to that link, e.g. a used /pair code.
  const launch = await App.getLaunchUrl().catch(() => undefined);
  if (launch?.url && sessionStorage.getItem(LAUNCH_URL_KEY) !== launch.url) {
    sessionStorage.setItem(LAUNCH_URL_KEY, launch.url);
    await openLink(launch.url);
  }

  // The theme is the `dark` class and the palette attribute on <html>
  // (app.html bootstrap, Settings › Appearance, the business palette).
  let frame = 0;
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => void syncSystemBars().catch(() => {}));
  };
  new MutationObserver(schedule).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-palette', 'data-surface-theme', 'style'],
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', schedule);
  schedule();
}
