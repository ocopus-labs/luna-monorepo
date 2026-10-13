import type { PushConfig, PushDevice, PushSubscriptionInput } from '@ocopus/client-core';
import {
  WEB_PUSH_SIGN_OUT_TIMEOUT_MS,
  base64UrlToBytes,
  pushSupport,
  resyncReason,
  subscribedWithKey,
  type PushDeviceInfo,
  type SupportSignals,
  type WebPushState,
} from './push-device';

/**
 * Web Push in the browser (pwa-brief §6.7, PUSH-07): support detection
 * (including iOS, where push needs the Home Screen app), turning alerts on
 * and off from a tap, the start-up resubscribe when the VAPID key or the
 * endpoint changed, the daily re-PUT, and sign-out step 2b (§6.9).
 *
 * Framework-light: the store holds runes for the Notifications screen, and
 * everything browser- or API-specific comes in through {@link WebPushDeps},
 * so the rules are unit-tested with fakes (`push.svelte.test.ts`). The app
 * wires the real ones in `web-push.ts`.
 *
 * The permission prompt is only ever shown from {@link WebPush.turnOn},
 * which the screen calls from a click (§6.8: no prompt on page load).
 */

export type WebPushStatus =
  | 'loading'
  /** The server has no Web Push keys: hide the row. */
  | 'hidden'
  | 'unsupported'
  | 'ios-install'
  /** Supported and not on for this user here (permission not asked, or granted but off). */
  | 'default'
  | 'requesting'
  | 'denied'
  | 'subscribed'
  | 'error';

/** The slice of `PushSubscription` used here. */
export interface BrowserSubscription {
  endpoint: string;
  options: { applicationServerKey: ArrayBuffer | null };
  toJSON(): { endpoint?: string; expirationTime?: number | null; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}

export interface WebPushDeps {
  api: {
    config(): Promise<PushConfig>;
    upsert(input: PushSubscriptionInput): Promise<PushDevice>;
    list(): Promise<PushDevice[]>;
    remove(id: string): Promise<void>;
    enableBusiness(businessId: string, subscriptionId: string): Promise<void>;
    test(id: string): Promise<void>;
  };
  browser: {
    /** `PushManager`, `Notification` and `serviceWorker` all exist. */
    pushApi(): boolean;
    permission(): NotificationPermission;
    requestPermission(): Promise<NotificationPermission>;
    /** Our active registration's push manager, or null (no worker). */
    pushManager(): Promise<{
      getSubscription(): Promise<BrowserSubscription | null>;
      subscribe(options: {
        userVisibleOnly: true;
        applicationServerKey: Uint8Array<ArrayBuffer>;
      }): Promise<BrowserSubscription>;
    } | null>;
    support(): Pick<SupportSignals, 'installPlatform' | 'installed'>;
    describe(): Promise<PushDeviceInfo>;
  };
  store: {
    get(): WebPushState | null;
    set(state: WebPushState): void;
    clear(): void;
  };
  now?: () => number;
}

/** `PUT /push/subscriptions` body from a browser subscription. */
function subscriptionInput(
  sub: BrowserSubscription,
  device: PushDeviceInfo,
  previousEndpoint: string | undefined,
): PushSubscriptionInput {
  const json = sub.toJSON();
  const keys = json.keys ?? {};
  if (!keys.p256dh || !keys.auth) throw new Error('The browser returned no subscription keys.');
  return {
    channel: 'webpush',
    endpoint: sub.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
    expirationTime: json.expirationTime ?? null,
    deviceLabel: device.label,
    platform: device.platform,
    browser: device.browser,
    standalone: device.standalone,
    ...(previousEndpoint && previousEndpoint !== sub.endpoint && { previousEndpoint }),
  };
}

export class WebPush {
  status = $state<WebPushStatus>('loading');
  /** This browser's server row while subscribed. */
  device = $state.raw<PushDevice | null>(null);
  /** This browser's subscription id (`pushSubscriptionId`) while subscribed. */
  subscriptionId = $state<string | null>(null);
  /** Why the last turn-on failed, for the inline alert. */
  failure = $state<string | null>(null);

  #deps: WebPushDeps;
  #config: PushConfig | null = null;
  #now: () => number;
  /** One run at a time: start-up, a tap and a worker message can race. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(deps: WebPushDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }


  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(fn, fn);
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #configured(): Promise<PushConfig> {
    this.#config ??= await this.#deps.api.config();
    return this.#config;
  }

  async #support(): Promise<'hidden' | 'unsupported' | 'ios-install' | 'supported'> {
    const config = await this.#configured();
    const { browser } = this.#deps;
    const manager = browser.pushApi() ? await browser.pushManager() : null;
    return pushSupport({
      configured: config.enabled && !!config.vapidPublicKey && config.channels.webpush,
      pushApi: browser.pushApi(),
      workerActive: manager !== null,
      ...browser.support(),
    });
  }

  /**
   * Re-register with the server when needed and report the state (§6.7 "on
   * app start"). Only for the user who turned alerts on in this browser: a
   * browser whose alerts were turned off is never subscribed silently.
   */
  start(userId: string): Promise<WebPushStatus> {
    return this.#serial(async () => {
      try {
        this.status = await this.#start(userId);
      } catch {
        // Offline or a 5xx: say what we know; the next start tries again.
        const state = this.#deps.store.get();
        this.subscriptionId = state?.userId === userId ? state.subscriptionId : null;
        this.status = this.subscriptionId ? 'subscribed' : 'default';
        if (this.status === 'default' && this.#deps.browser.pushApi()) {
          if (this.#deps.browser.permission() === 'denied') this.status = 'denied';
        }
      }
      return this.status;
    });
  }

  async #start(userId: string): Promise<WebPushStatus> {
    const support = await this.#support();
    if (support !== 'supported') {
      this.device = null;
      return support;
    }
    const { browser, store, api } = this.#deps;
    const permission = browser.permission();
    const state = store.get();
    const mine = state && state.userId === userId ? state : null;
    // Another account's registration left behind (its session ended without
    // sign-out): stop it here, so this person never sees that account's
    // alerts. The push service then answers 410 and the server prunes it.
    if (state && !mine) {
      const manager = await browser.pushManager();
      await this.#forget((await manager?.getSubscription()) ?? null);
    }
    if (permission === 'denied') return 'denied';
    if (permission !== 'granted' || !mine) {
      this.device = null;
      this.subscriptionId = null;
      return 'default';
    }

    const config = await this.#configured();
    const key = config.vapidPublicKey!;
    const manager = (await browser.pushManager())!;
    let sub = await manager.getSubscription();
    const reason = resyncReason(
      mine,
      sub
        ? { endpoint: sub.endpoint, keyMatches: subscribedWithKey(sub.options.applicationServerKey, key) }
        : null,
      key,
      this.#now(),
    );
    if (!reason) {
      // Up to date: no request. The screen reconciles with its device list.
      this.subscriptionId = mine.subscriptionId;
      return 'subscribed';
    }

    // Removed from another device ("Other devices" › Remove): stay off.
    const devices = await api.list();
    if (!devices.some((d) => d.id === mine.subscriptionId)) return this.#forget(sub);

    if (reason === 'key' && sub) {
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
    // Permission is granted, so this never prompts.
    sub ??= await manager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToBytes(key),
    });
    const device = await api.upsert(
      subscriptionInput(sub, await browser.describe(), mine.endpoint),
    );
    store.set({
      subscriptionId: device.id,
      userId,
      endpoint: sub.endpoint,
      vapidPublicKey: key,
      registeredAt: this.#now(),
    });
    this.device = device;
    this.subscriptionId = device.id;
    return 'subscribed';
  }

  async #forget(sub: BrowserSubscription | null): Promise<WebPushStatus> {
    await sub?.unsubscribe().catch(() => false);
    this.#deps.store.clear();
    this.device = null;
    this.subscriptionId = null;
    return 'default';
  }

  /**
   * The screen's device list no longer has this browser (removed from
   * another device): unsubscribe here too and show it as off.
   */
  forgetRemoved(): Promise<void> {
    return this.#serial(async () => {
      const manager = this.#deps.browser.pushApi() ? await this.#deps.browser.pushManager() : null;
      this.status = await this.#forget((await manager?.getSubscription()) ?? null);
    });
  }

  /**
   * Turn alerts on in this browser (from a click): permission, subscribe,
   * `PUT /push/subscriptions`, remember the id, then turn the current
   * business on with its role defaults (§6.7 steps 1–5).
   */
  turnOn(userId: string, businessId: string | null): Promise<WebPushStatus> {
    return this.#serial(async () => {
      this.failure = null;
      const { browser, api, store } = this.#deps;
      try {
        if ((await this.#support()) !== 'supported') return this.status;
        let permission = browser.permission();
        if (permission === 'default') {
          this.status = 'requesting';
          permission = await browser.requestPermission();
        }
        if (permission === 'denied') return (this.status = 'denied');
        // Dismissed without choosing: nothing changes.
        if (permission !== 'granted') return (this.status = 'default');
        this.status = 'requesting';

        const key = (await this.#configured()).vapidPublicKey!;
        const manager = (await browser.pushManager())!;
        let sub = await manager.getSubscription();
        if (sub && !subscribedWithKey(sub.options.applicationServerKey, key)) {
          await sub.unsubscribe().catch(() => false);
          sub = null;
        }
        sub ??= await manager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(key),
        });
        const prev = store.get();
        const previous = prev && prev.userId === userId ? prev.endpoint : undefined;
        let device = await api.upsert(subscriptionInput(sub, await browser.describe(), previous));
        store.set({
          subscriptionId: device.id,
          userId,
          endpoint: sub.endpoint,
          vapidPublicKey: key,
          registeredAt: this.#now(),
        });
        if (businessId && !device.businessIds.includes(businessId)) {
          await api.enableBusiness(businessId, device.id);
          device = { ...device, businessIds: [...device.businessIds, businessId] };
        }
        this.device = device;
        this.subscriptionId = device.id;
        return (this.status = 'subscribed');
      } catch (error) {
        this.failure = error instanceof Error ? error.message : String(error);
        return (this.status = 'error');
      }
    });
  }

  /**
   * Turn alerts off in this browser: unsubscribe, delete the server row,
   * forget the id (§6.7). Permission stays granted; nothing is sent here
   * until someone turns alerts on again.
   */
  turnOff(): Promise<void> {
    return this.#serial(async () => {
      const id = this.#deps.store.get()?.subscriptionId ?? this.device?.id ?? null;
      const manager = this.#deps.browser.pushApi() ? await this.#deps.browser.pushManager() : null;
      await (await manager?.getSubscription())?.unsubscribe().catch(() => false);
      if (id) await this.#deps.api.remove(id);
      this.#deps.store.clear();
      this.device = null;
      this.subscriptionId = null;
      this.status = 'default';
    });
  }

  /** "Send test" (`POST /push/subscriptions/:id/test`). */
  async sendTest(): Promise<void> {
    const id = this.subscriptionId;
    if (id) await this.#deps.api.test(id);
  }

  /** The device row changed elsewhere on the screen (a business turned on or off). */
  setDevice(device: PushDevice): void {
    if (device.id === this.subscriptionId) this.device = device;
  }

  /**
   * Sign-out step 2b and impersonation start/stop (§6.9): delete the server
   * row while the session still authorises it (3 s at most), unsubscribe,
   * forget the id. Never throws: sign-out must always complete.
   */
  signOut(): Promise<void> {
    return this.#serial(async () => {
      const state = this.#deps.store.get();
      if (state) {
        await Promise.race([
          this.#deps.api.remove(state.subscriptionId).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, WEB_PUSH_SIGN_OUT_TIMEOUT_MS)),
        ]);
      }
      try {
        const manager = this.#deps.browser.pushApi() ? await this.#deps.browser.pushManager() : null;
        await (await manager?.getSubscription())?.unsubscribe();
      } catch {
        /* no worker, or already gone */
      }
      this.#deps.store.clear();
      this.device = null;
      this.subscriptionId = null;
      this.status = 'default';
    });
  }
}

export function createWebPush(deps: WebPushDeps): WebPush {
  return new WebPush(deps);
}
