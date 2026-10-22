import {
  ApiError,
  STORAGE_KEYS,
  browserStorage,
  fetchGuestPushConfig,
  guestPushLocal,
  guestPushScopeKey,
  removeGuestPush,
  subscribeGuestPush,
  vapidKeyBytes,
  type BrowserPushSubscriptionJson,
  type GuestPushConfig,
} from '@ocopus/client-core';
import { onGuestHost } from '$lib/guest-host';
import { describePushDevice } from '$lib/pwa/push-device';
import { i18n } from '$lib/i18n/locale.svelte';
import { storeClient } from './customer.svelte';

/**
 * Guest web push in the browser (CX10, consumer-pages-plan v2 §10).
 *
 * - **Never a cold prompt.** Nothing registers or asks until the guest taps
 *   "Turn on"; only then is the worker registered and the browser's own
 *   permission prompt shown.
 * - **Our own small worker** (`/guest-sw.js`: show a push, open its link) on
 *   the guest host, at `/`. On the app host the staff worker may already own
 *   `/` (it shows any push the same way), else the guest worker takes the
 *   tracker's path only, so it never sits under staff pages.
 * - **This browser remembers ids only** (`STORAGE_KEYS.guestPush`): the
 *   subscription id and scope per order link or for the account.
 */

export type GuestPushStatus =
  /** Working out what this browser can do. */
  | 'checking'
  /** The server has no VAPID keys: nothing to offer (never a fake switch). */
  | 'hidden'
  /** No Push API (iOS Safari outside a Home Screen app, private windows, old browsers). */
  | 'unsupported'
  /** Supported, not on. */
  | 'off'
  /** The browser's prompt is up / we're registering. */
  | 'busy'
  | 'on'
  /** The guest (or the browser) said no to notifications for this site. */
  | 'blocked';

let configPromise: Promise<GuestPushConfig | null> | null = null;

/** `GET public/push/config`, once per page load (null when it can't be read). */
export function guestPushConfig(): Promise<GuestPushConfig | null> {
  configPromise ??= fetchGuestPushConfig(storeClient()).catch(() => {
    configPromise = null;
    return null;
  });
  return configPromise;
}

export function pushApiAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** Wait for a registration's worker to be active (a fresh install takes a moment). */
function whenActive(
  reg: ServiceWorkerRegistration,
  timeoutMs = 10_000,
): Promise<ServiceWorkerRegistration> {
  if (reg.active) return Promise.resolve(reg);
  const worker = reg.installing ?? reg.waiting;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('service worker did not activate')), timeoutMs);
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'activated') {
        clearTimeout(timer);
        resolve(reg);
      }
    });
  });
}

/** The scope our guest worker takes on this host. */
export function guestWorkerScope(guestHost: boolean): string {
  return guestHost ? '/' : '/order/track/';
}

/**
 * The registration that will receive guest pushes: an active one that
 * already controls this page's scope (the staff worker on the app host),
 * else our guest worker. Only called after the guest's tap.
 */
async function findRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const container = navigator.serviceWorker;
  for (const path of [location.pathname, guestWorkerScope(onGuestHost())]) {
    const reg = await container.getRegistration(path).catch(() => undefined);
    if (reg?.active) return reg;
  }
  return undefined;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const container = navigator.serviceWorker;
  const existing = await findRegistration();
  if (existing) return existing;
  const reg = await container.register('/guest-sw.js', {
    scope: guestWorkerScope(onGuestHost()),
    updateViaCache: 'none',
  });
  return whenActive(reg);
}

function toJson(sub: PushSubscription): BrowserPushSubscriptionJson | null {
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } };
}

/** This browser's subscription, made with our VAPID key (asked for only when `create`). */
async function browserSubscription(
  vapidKey: string,
  create: boolean,
): Promise<BrowserPushSubscriptionJson | null> {
  const reg = create ? await registration() : await findRegistration();
  if (!reg?.pushManager) return null;
  const current = await reg.pushManager.getSubscription();
  if (current) return toJson(current);
  if (!create) return null;
  const made = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: vapidKeyBytes(vapidKey) as BufferSource,
  });
  return toJson(made);
}

function deviceLabel(): string {
  return describePushDevice({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
  }).label;
}

/**
 * One switch: an order's updates (with its tracking token) or the signed-in
 * account's ("This browser" in the account). Create it in a component and
 * call `start()` from `onMount`.
 */
export class GuestPush {
  status = $state<GuestPushStatus>('checking');
  /** `account` once a signed-in guest's order switch lands on their account. */
  scope = $state<'account' | 'order' | null>(null);
  /** The last action failed (shown under the control; cleared on the next try). */
  failed = $state<'on' | 'off' | null>(null);

  readonly #token: string | null;
  #vapidKey: string | null = null;

  constructor(trackingToken: string | null) {
    this.#token = trackingToken;
  }

  #local() {
    return guestPushLocal(browserStorage(), guestPushScopeKey(this.#token));
  }

  /** This browser's subscription id for this scope (the account's device list marks it). */
  get localId(): string | null {
    void this.status;
    return this.#local().read()?.id ?? null;
  }

  async start(): Promise<void> {
    if (!pushApiAvailable()) {
      this.status = 'unsupported';
      return;
    }
    const config = await guestPushConfig();
    if (!config?.enabled || !config.vapidPublicKey) {
      this.status = 'hidden';
      return;
    }
    this.#vapidKey = config.vapidPublicKey;
    if (Notification.permission === 'denied') {
      this.status = 'blocked';
      return;
    }
    const saved = this.#local().read();
    if (!saved || Notification.permission !== 'granted') {
      if (saved) this.#local().clear();
      this.status = 'off';
      return;
    }
    // Still subscribed in this browser? Refresh it quietly (keys rotate; the
    // server's "last used" keeps it out of the 180-day sweep).
    try {
      const sub = await browserSubscription(this.#vapidKey, false);
      if (!sub) {
        this.#local().clear();
        this.status = 'off';
        return;
      }
      this.scope = saved.scope;
      this.status = 'on';
      const fresh = await subscribeGuestPush(storeClient(), {
        subscription: sub,
        trackingToken: this.#token,
        deviceLabel: deviceLabel(),
        locale: i18n.locale,
        refresh: true,
      });
      this.#local().write({ id: fresh.id, scope: fresh.scope });
      this.scope = fresh.scope;
    } catch (err) {
      // The order ended or the row is gone: show it as off, quietly.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        this.#local().clear();
        this.status = 'off';
      }
    }
  }

  /** The guest tapped "Turn on": only now does the browser ask. */
  async turnOn(): Promise<void> {
    if (!this.#vapidKey || this.status === 'busy') return;
    this.failed = null;
    this.status = 'busy';
    try {
      const permission =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        this.status = permission === 'denied' ? 'blocked' : 'off';
        return;
      }
      const sub = await browserSubscription(this.#vapidKey, true);
      if (!sub) throw new Error('no subscription');
      const saved = await subscribeGuestPush(storeClient(), {
        subscription: sub,
        trackingToken: this.#token,
        deviceLabel: deviceLabel(),
        locale: i18n.locale,
      });
      this.#local().write({ id: saved.id, scope: saved.scope });
      this.scope = saved.scope;
      this.status = 'on';
    } catch {
      this.failed = 'on';
      this.status = 'off';
    }
  }

  /**
   * "Turn off": the server forgets this browser for this scope. The browser
   * keeps its push subscription (another order or the account may use it).
   */
  async turnOff(): Promise<void> {
    const saved = this.#local().read();
    if (this.status === 'busy') return;
    this.failed = null;
    this.status = 'busy';
    try {
      if (saved) await removeGuestPush(storeClient(), saved.id, this.#token);
      this.#local().clear();
      this.scope = null;
      this.status = 'off';
    } catch {
      this.failed = 'off';
      this.status = 'on';
    }
  }
}

/**
 * Sign-out on a shared phone (CX10): the account's browser row goes (the
 * session still proves it), every order this browser followed stops too
 * (the browser's push subscription is dropped, so the push service answers
 * 410 and the server forgets those rows on the next send), and the stored
 * ids are cleared. Best effort: sign-out never waits on a failure here.
 */
export async function forgetGuestPushOnSignOut(): Promise<void> {
  const areas = browserStorage();
  const local = areas.local;
  if (!local) return;
  const prefix = `device:${STORAGE_KEYS.guestPush.name}:`;
  const keys: string[] = [];
  for (let i = 0; i < local.length; i++) {
    const k = local.key(i);
    if (k?.startsWith(prefix)) keys.push(k);
  }
  if (!keys.length) return;
  const account = guestPushLocal(areas, guestPushScopeKey(null)).read();
  if (account) await removeGuestPush(storeClient(), account.id).catch(() => undefined);
  if (pushApiAvailable()) {
    const reg = await findRegistration().catch(() => undefined);
    const sub = await reg?.pushManager?.getSubscription().catch(() => null);
    await sub?.unsubscribe().catch(() => false);
  }
  for (const k of keys) local.removeItem(k);
}
