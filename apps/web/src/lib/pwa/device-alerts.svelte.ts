import { detectRuntime } from '@ocopus/client-core';
import { IS_SPA } from '$lib/platform';
import type { WebPushStatus } from './push.svelte';

/**
 * "Order alerts on this device" for Account › Notifications (PUSH-08), over
 * whichever channel this device uses: Web Push in a browser
 * (`$lib/pwa/web-push`), FCM in the Android app (`$lib/native/push`). Both
 * register through the same `/push/subscriptions` API, so the rest of the
 * screen (per-business toggles, other devices) is the same.
 */

let currentBusiness: string | null = null;

/** The tenant layout reports the business on screen; "Turn on" enables it first. */
export function rememberAlertsBusiness(businessId: string | null): void {
  currentBusiness = businessId;
}

export function lastAlertsBusiness(): string | null {
  return currentBusiness;
}

export interface DeviceAlerts {
  readonly channel: 'webpush' | 'fcm';
  readonly status: WebPushStatus;
  readonly subscriptionId: string | null;
  readonly failure: string | null;
  /** Whether "Turn off" exists here (Android: the OS settings own it). */
  readonly canTurnOff: boolean;
  load(): Promise<void>;
  turnOn(businessId: string | null): Promise<void>;
  turnOff(): Promise<void>;
  sendTest(): Promise<void>;
  /** The device list no longer has this one (removed from another device). */
  forgetRemoved(): Promise<void>;
}

class NativeAlerts implements DeviceAlerts {
  readonly channel = 'fcm' as const;
  readonly canTurnOff = false;
  status = $state<WebPushStatus>('loading');
  subscriptionId = $state<string | null>(null);
  failure = $state<string | null>(null);
  #userId: string;

  constructor(userId: string) {
    this.#userId = userId;
  }

  #apply(snapshot: { status: string; subscriptionId: string | null }) {
    this.subscriptionId = snapshot.subscriptionId;
    this.status =
      snapshot.status === 'unavailable'
        ? 'hidden'
        : snapshot.status === 'registered' && snapshot.subscriptionId
          ? 'subscribed'
          : snapshot.status === 'denied'
            ? 'denied'
            : snapshot.status === 'error'
              ? 'error'
              : 'default';
  }

  async load() {
    try {
      const push = await import('$lib/native/push');
      this.#apply(await push.nativePushSnapshot(this.#userId));
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
      this.status = 'error';
    }
  }

  async turnOn(businessId: string | null) {
    this.failure = null;
    this.status = 'requesting';
    try {
      const push = await import('$lib/native/push');
      this.#apply(await push.nativePushTurnOn(this.#userId, businessId));
    } catch (error) {
      this.failure = error instanceof Error ? error.message : String(error);
      this.status = 'error';
    }
  }

  async turnOff() {
    /* Android: Settings › Apps › Notifications. */
  }

  async sendTest() {
    if (!this.subscriptionId) return;
    const [{ sendTestPush }, { browserStaffClient }] = await Promise.all([
      import('@ocopus/client-core'),
      import('$lib/session/staff'),
    ]);
    await sendTestPush(browserStaffClient(), this.subscriptionId);
  }

  async forgetRemoved() {
    // The app re-registers on its next sync; show it as off until then.
    this.subscriptionId = null;
    this.status = 'default';
  }
}

class BrowserAlerts implements DeviceAlerts {
  readonly channel = 'webpush' as const;
  readonly canTurnOff = true;
  #userId: string;
  #store = $state<import('./push.svelte').WebPush | null>(null);
  #loadFailure = $state<string | null>(null);

  constructor(userId: string) {
    this.#userId = userId;
  }

  get status(): WebPushStatus {
    if (this.#loadFailure) return 'error';
    return this.#store?.status ?? 'loading';
  }
  get subscriptionId() {
    return this.#store?.subscriptionId ?? null;
  }
  get failure() {
    return this.#loadFailure ?? this.#store?.failure ?? null;
  }

  async load() {
    try {
      const { webPush } = await import('./web-push');
      this.#store = webPush();
      this.#loadFailure = null;
      await this.#store.start(this.#userId);
    } catch (error) {
      this.#loadFailure = error instanceof Error ? error.message : String(error);
    }
  }
  async turnOn(businessId: string | null) {
    await this.#store?.turnOn(this.#userId, businessId);
  }
  async turnOff() {
    await this.#store?.turnOff();
  }
  async sendTest() {
    await this.#store?.sendTest();
  }
  async forgetRemoved() {
    await this.#store?.forgetRemoved();
  }
}

export function createDeviceAlerts(userId: string): DeviceAlerts {
  return IS_SPA && detectRuntime() === 'capacitor-android'
    ? new NativeAlerts(userId)
    : new BrowserAlerts(userId);
}
