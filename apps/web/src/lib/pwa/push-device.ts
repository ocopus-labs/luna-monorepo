import type { PushBrowser, PushPlatform } from '@ocopus/domain/browser';
import type { InstallPlatform } from './platform';

/**
 * Pure pieces of Web Push in the browser (pwa-brief §6.7, PUSH-07), kept
 * apart from the rune store so they're unit-tested and the service worker
 * can share them: device description, support detection, VAPID key
 * comparison and the daily re-registration rule.
 */

/** What the server is told about this browser (a label for "Other devices"; never trusted). */
export interface PushDeviceInfo {
  label: string;
  platform: PushPlatform;
  browser: PushBrowser;
  standalone: boolean;
}

export interface DeviceSignals {
  readonly userAgent: string;
  /** `navigator.maxTouchPoints`: iPadOS reports a Mac user agent. */
  readonly maxTouchPoints?: number;
  /** Running as the installed app (display-mode standalone, iOS Home Screen). */
  readonly standalone?: boolean;
  /** UA-CH `model` on Android ("Pixel 8"), when the browser shares it. */
  readonly model?: string | null;
}

const PLATFORM_NAMES: Record<PushPlatform, string> = {
  android: 'Android',
  ios: 'iPhone',
  ipados: 'iPad',
  macos: 'Mac',
  windows: 'Windows',
  linux: 'Linux',
  chromeos: 'Chromebook',
  other: 'This device',
};

const BROWSER_NAMES: Record<PushBrowser, string> = {
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
  safari: 'Safari',
  samsung: 'Samsung Internet',
  other: 'Browser',
};

export function pushPlatformOf(ua: string, maxTouchPoints = 0): PushPlatform {
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'ipados';
  if (/iPhone|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Windows/.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos';
  if (/Linux/.test(ua)) return 'linux';
  return 'other';
}

export function pushBrowserOf(ua: string): PushBrowser {
  if (/SamsungBrowser\//.test(ua)) return 'samsung';
  if (/Edg(A|iOS)?\//.test(ua)) return 'edge';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'safari';
  return 'other';
}

/**
 * "Pixel 8 · Chrome", "Windows · Edge", "iPhone · Home Screen app". At most
 * 60 characters (the API's limit).
 */
export function describePushDevice(signals: DeviceSignals): PushDeviceInfo {
  const platform = pushPlatformOf(signals.userAgent, signals.maxTouchPoints);
  const browser = pushBrowserOf(signals.userAgent);
  const standalone = !!signals.standalone;
  const model = signals.model?.trim();
  const where = platform === 'android' && model ? model : PLATFORM_NAMES[platform];
  const how =
    standalone && (platform === 'ios' || platform === 'ipados')
      ? 'Home Screen app'
      : standalone
        ? `${BROWSER_NAMES[browser]} app`
        : BROWSER_NAMES[browser];
  return { label: `${where} · ${how}`.slice(0, 60), platform, browser, standalone };
}

/** What the "Order alerts on this device" row can offer before permission (§6.8). */
export type PushSupport =
  /** The server has no Web Push keys: the row is hidden (GAPS-40, never a fake toggle). */
  | 'hidden'
  /** No Push API, or no active service worker (dev builds, private windows). */
  | 'unsupported'
  /** iPhone/iPad outside the Home Screen app: push needs it (iOS 16.4+). */
  | 'ios-install'
  | 'supported';

export interface SupportSignals {
  /** `GET /push/config`: enabled with a VAPID key. */
  readonly configured: boolean;
  /** `PushManager`, `Notification` and `serviceWorker` all exist. */
  readonly pushApi: boolean;
  /** Our worker is registered and active. */
  readonly workerActive: boolean;
  readonly installPlatform: InstallPlatform;
  readonly installed: boolean;
}

export function pushSupport(s: SupportSignals): PushSupport {
  if (!s.configured) return 'hidden';
  const ios = s.installPlatform === 'ios-safari' || s.installPlatform === 'ios-other';
  // iOS exposes the Push API only inside the Home Screen app.
  if (ios && !s.installed) return 'ios-install';
  if (!s.pushApi || !s.workerActive) return 'unsupported';
  return 'supported';
}

/** VAPID public key (base64url) → the bytes `pushManager.subscribe` wants. */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function bytesToBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let raw = '';
  for (const b of view) raw += String.fromCharCode(b);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Whether a browser subscription was made with this VAPID key. A rotated key
 * invalidates every subscription (§6.5), so a mismatch means resubscribe.
 * An unknown key (older browsers don't expose it) counts as a match.
 */
export function subscribedWithKey(
  applicationServerKey: ArrayBuffer | null | undefined,
  vapidPublicKey: string,
): boolean {
  if (!applicationServerKey) return true;
  return bytesToBase64Url(applicationServerKey) === vapidPublicKey.replace(/=+$/, '');
}

/** The re-PUT interval: `updated_at` then shows the device is alive (§6.7). */
export const WEB_PUSH_REFRESH_MS = 24 * 60 * 60 * 1000;
/** Sign-out waits this long for the DELETE at most (§6.9). */
export const WEB_PUSH_SIGN_OUT_TIMEOUT_MS = 3000;

/** What this browser remembers (`device:web-push-state`). */
export interface WebPushState {
  subscriptionId: string;
  userId: string;
  endpoint: string;
  vapidPublicKey: string;
  registeredAt: number;
}

export type ResyncReason = 'key' | 'endpoint' | 'missing' | 'daily';

/**
 * Why this browser must register again on start-up, or null when the server
 * already has it. Only for the user who turned alerts on here: a device
 * that was turned off (no state) is never subscribed silently.
 */
export function resyncReason(
  state: WebPushState,
  current: { endpoint: string; keyMatches: boolean } | null,
  vapidPublicKey: string,
  now: number,
): ResyncReason | null {
  if (!current) return 'missing';
  if (!current.keyMatches || state.vapidPublicKey !== vapidPublicKey) return 'key';
  if (current.endpoint !== state.endpoint) return 'endpoint';
  if (now - state.registeredAt >= WEB_PUSH_REFRESH_MS) return 'daily';
  return null;
}

/** The platform-specific one-liner under the "blocked" state (§6.8). */
export function deniedHint(platform: InstallPlatform, appName: string): string {
  switch (platform) {
    case 'ios-safari':
    case 'ios-other':
      return `On iPhone and iPad: Settings › Notifications › ${appName}.`;
    case 'android':
      return 'In Chrome: tap the icon left of the address, then Permissions › Notifications.';
    case 'firefox':
      return 'In Firefox: click the icon left of the address, then clear the Notifications block.';
    case 'safari-mac':
      return 'In Safari: Settings › Websites › Notifications.';
    default:
      return 'In Chrome or Edge: click the icon left of the address, then Site settings › Notifications.';
  }
}
