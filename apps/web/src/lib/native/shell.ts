import { CLIENT_TOO_OLD_STATUS } from '@ocopus/domain/browser';

/**
 * Pure decisions for the native app shells (NAT-03), kept apart from
 * `capacitor.ts` so they are unit-tested and so nothing here pulls a
 * Capacitor import into the web bundle.
 */

/**
 * Screens the hardware back button leaves the app from instead of going back
 * (native-apps-brief §NAT-03 "hardware back button"): sign-in, the account
 * home, a business's home, and the holding screens. Going "back" from them
 * would land on a sign-in page or a redirect, so Android's convention (back
 * at the root closes the app) applies.
 */
export function isRootPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (['/', '/login', '/dashboard', '/consent', '/maintenance', '/business/setup'].includes(path)) {
    return true;
  }
  // `/[business]/[slug]`: a business's home (two segments, not a known top-level area).
  const segments = path.split('/').filter(Boolean);
  return segments.length === 2 && !TOP_LEVEL.has(segments[0] ?? '');
}

/** Top-level staff areas whose two-segment paths are pages, not a business home. */
const TOP_LEVEL = new Set(['admin', 'dashboard', 'business', 'consent', 'maintenance', 'credits']);

export type BackAction = 'close-overlay' | 'exit' | 'history-back';

/** SvelteKit's history index in `history.state` (one more per in-app push). */
export const SVELTEKIT_HISTORY_INDEX = 'sveltekit:history';

/**
 * Whether there is an in-app page to go back to: the current SvelteKit
 * history index is past the one this app session started on. The WebView's
 * own `canGoBack` isn't enough: Chromium marks history entries made without
 * a user gesture (redirects, `goto` after a load) as skippable and then
 * reports false while SvelteKit still has pages behind.
 */
export function hasInAppHistory(state: unknown, bootIndex: number | null): boolean {
  const index = (state as Record<string, unknown> | null)?.[SVELTEKIT_HISTORY_INDEX];
  return typeof index === 'number' && bootIndex !== null && index > bootIndex;
}

/** What the hardware back button does on this screen. */
export function backAction(input: {
  pathname: string;
  canGoBack: boolean;
  overlayOpen: boolean;
}): BackAction {
  if (input.overlayOpen) return 'close-overlay';
  if (isRootPath(input.pathname) || !input.canGoBack) return 'exit';
  return 'history-back';
}

/**
 * Path prefixes an App Link may claim that this build of the app can't open
 * yet, so they go to the browser instead: the invitation page lives in the
 * web's `(public)` group, which the SPA doesn't ship (TAURI-02). TODO(NAT-04):
 * an in-app invitation screen; `/pair/` waits for the device-side pairing UI.
 */
const BROWSER_ONLY_PREFIXES = ['/invite/', '/pair/'];

export type DeepLinkAction =
  { kind: 'navigate'; path: string } | { kind: 'browser'; url: string } | { kind: 'ignore' };

/**
 * Where an opened link goes (Android App Links, native-apps-brief §4.3). Only
 * `https` links reach the app (the intent filter), on the configured host;
 * anything else is ignored rather than navigated, so a crafted intent can't
 * steer the WebView to another origin.
 */
export function resolveDeepLink(raw: string): DeepLinkAction {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'ignore' };
  }
  if (url.protocol !== 'https:') return { kind: 'ignore' };
  if (BROWSER_ONLY_PREFIXES.some((p) => url.pathname.startsWith(p))) {
    return { kind: 'browser', url: url.href };
  }
  return { kind: 'navigate', path: `${url.pathname}${url.search}${url.hash}` || '/' };
}

/** Whether an API response says this app build is below the minimum (tauri-offline-brief §3.12). */
export function isClientTooOld(status: number): boolean {
  return status === CLIENT_TOO_OLD_STATUS;
}

/**
 * Any CSS colour → `#rrggbb` via a 1×1 canvas (the page's tokens are
 * `oklch()`, which Android's `Color.parseColor` can't read). Null when it
 * can't be read.
 */
export function cssColorToHex(color: string, doc: Document = document): string | null {
  const canvas = doc.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#000000';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
