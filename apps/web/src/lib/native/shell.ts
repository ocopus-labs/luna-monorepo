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
  if (
    [
      '/',
      '/login',
      '/dashboard',
      '/consent',
      '/maintenance',
      '/business/setup',
      '/start',
      '/device',
    ].includes(path)
  ) {
    return true;
  }
  // `/[business]/[slug]`: a business's home (two segments, not a known top-level area).
  const segments = path.split('/').filter(Boolean);
  if (TOP_LEVEL.has(segments[0] ?? '')) return false;
  if (segments.length === 2) return true;
  // A device mode's own home (NAT-04): the Captain floor and Owner home.
  return segments.length === 3 && MODE_HOMES.has(segments[2] ?? '');
}

/** Top-level staff areas whose two-segment paths are pages, not a business home. */
const TOP_LEVEL = new Set([
  'admin',
  'dashboard',
  'business',
  'consent',
  'maintenance',
  'credits',
  'invite',
  'pair',
]);

/** Business screens that are a device mode's home, so back leaves the app there. */
const MODE_HOMES = new Set(['captain', 'owner']);

/**
 * A kiosk mode's own screen (NAT-06): the kitchen display or the till, at any
 * depth. Back there would walk the history into sign-in and the start
 * redirect, so a held kiosk stays put.
 */
const KIOSK_HOMES = new Set(['kitchen-display', 'pos']);

function isKioskHome(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  return !TOP_LEVEL.has(segments[0] ?? '') && KIOSK_HOMES.has(segments[2] ?? '');
}

export type BackAction = 'close-overlay' | 'exit' | 'history-back' | 'stay';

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

/**
 * What the hardware back button does on this screen. While the kiosk holds
 * the app (NAT-06), back never leaves it: finishing the activity would end
 * the pinned task, so a root screen just stays.
 */
export function backAction(input: {
  pathname: string;
  canGoBack: boolean;
  overlayOpen: boolean;
  kiosk?: boolean;
}): BackAction {
  if (input.overlayOpen) return 'close-overlay';
  if (input.kiosk && isKioskHome(input.pathname)) return 'stay';
  if (isRootPath(input.pathname) || !input.canGoBack) return input.kiosk ? 'stay' : 'exit';
  return 'history-back';
}

/** The desktop app's URL scheme (`apps/desktop` deep-link plugin). */
export const DESKTOP_SCHEME = 'ocopus';
const DESKTOP_LINK_HOSTS = new Set(['pair', 'invite']);

export type DeepLinkAction =
  | { kind: 'navigate'; path: string }
  /** The system-browser sign-in came back (TAURI-07): `code` or `error`. */
  | { kind: 'auth-callback'; code: string | null; error: string | null }
  | { kind: 'ignore' };

/**
 * Where an opened link goes (Android App Links, native-apps-brief §4.3). Only
 * `https` links reach the app (the intent filter), on the configured host;
 * anything else is ignored rather than navigated, so a crafted intent can't
 * steer the WebView to another origin. Every path the intent filter claims
 * opens in the app: `/invite/…` (the SPA ships the invitation page) and
 * `/pair/…` (the device pairing screen), NAT-04.
 *
 * The sign-in callback (`https://<host>/auth/callback?code=…`, or the app's
 * own scheme `<applicationId>://auth/callback?code=…`) is never navigated: it
 * goes to the pending sign-in (`$lib/auth/native-google.ts`), so the one-time
 * code never lands in the WebView's history or address bar.
 */
export function resolveDeepLink(raw: string): DeepLinkAction {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'ignore' };
  }
  const callback =
    url.protocol === 'https:'
      ? url.pathname === '/auth/callback'
      : url.protocol !== 'http:' && `/${url.host}${url.pathname}` === '/auth/callback';
  if (callback) {
    return {
      kind: 'auth-callback',
      code: url.searchParams.get('code'),
      error: url.searchParams.get('error'),
    };
  }
  const own = appSchemeLink(url);
  if (own) return own;
  if (url.protocol !== 'https:') return { kind: 'ignore' };
  return { kind: 'navigate', path: `${url.pathname}${url.search}${url.hash}` || '/' };
}

/**
 * A link on one of the apps' own schemes, or null for anything else:
 * - the desktop app's (TAURI-04): `ocopus://pair/<code>` and
 *   `ocopus://invite/<token>` open those screens; nothing else navigates;
 * - a launcher shortcut, home-screen widget or Quick Settings tile on
 *   Android: `<applicationId>://go/<target>`, sent explicitly to the app's
 *   activity. Only the allow-listed targets; `/start` picks the business and
 *   checks access.
 */
const WEB_PROTOCOLS = new Set(['https:', 'http:']);

function appSchemeLink(url: URL): DeepLinkAction | null {
  if (url.protocol === `${DESKTOP_SCHEME}:`) {
    return DESKTOP_LINK_HOSTS.has(url.host)
      ? { kind: 'navigate', path: `/${url.host}${url.pathname}${url.search}` }
      : { kind: 'ignore' };
  }
  const goLink = url.host === 'go' && !WEB_PROTOCOLS.has(url.protocol);
  if (!goLink) return null;
  const target = url.pathname.replace(/^\/+/, '');
  return isLaunchTarget(target)
    ? { kind: 'navigate', path: `/start?go=${target}` }
    : { kind: 'ignore' };
}

/**
 * Where a shortcut, widget or tile may open the app (`LaunchTarget` in
 * apps/mobile; `apps/mobile/test/native-parity.test.ts` keeps them equal).
 */
export const LAUNCH_TARGETS = ['home', 'new-sale', 'scan', 'orders', 'today'] as const;
export type LaunchTarget = (typeof LAUNCH_TARGETS)[number];

export function isLaunchTarget(value: unknown): value is LaunchTarget {
  return (LAUNCH_TARGETS as readonly unknown[]).includes(value);
}

/**
 * The screen a launch target opens in a business (`base` = its tenant base
 * path), or null for the business's usual landing screen.
 */
export function launchTargetPath(base: string, target: LaunchTarget): string | null {
  switch (target) {
    case 'new-sale':
      return `${base}/pos`;
    case 'scan':
      return `${base}/pos?scan=1`;
    case 'orders':
      return `${base}/orders`;
    case 'today':
      return `${base}/owner`;
    default:
      return null;
  }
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
