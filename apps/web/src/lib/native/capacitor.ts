import { App } from '@capacitor/app';
import { OcopusDevice, type AppInfo } from '@ocopus/capacitor-device';
import type { NativeDeviceBridge } from '@ocopus/client-core';
import { goto } from '$app/navigation';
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
 * Printing (NAT-05) and device modes / kiosk (NAT-04, NAT-06) hook in here
 * later.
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
  else if (action.kind === 'browser') await OcopusDevice.openInBrowser({ url: action.url });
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

let started = false;

const BOOT_INDEX_KEY = 'ocopus:native-boot-history-index';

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
    });
    if (action === 'close-overlay') closeTopOverlay();
    else if (action === 'history-back') history.back();
    else void App.exitApp();
  });

  await import('./push').then((push) => push.startNativePush()).catch(() => undefined);

  await App.addListener('appUrlOpen', ({ url }) => void openLink(url));
  const launch = await App.getLaunchUrl().catch(() => undefined);
  if (launch?.url) await openLink(launch.url);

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
