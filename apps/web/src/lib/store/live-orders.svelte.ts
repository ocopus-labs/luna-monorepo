import {
  browserStorage,
  fetchAccountOrders,
  mergeLiveOrders,
  readGuestOrders,
  rememberGuestOrder,
  type AccountOrder,
  type LiveOrder,
  type TrackedOrder,
} from '@ocopus/client-core';
import { customer, storeClient } from './customer.svelte';

/**
 * The orders still moving on this device (CX3, consumer-pages-plan v2 §5.2):
 * the ones this browser placed (kept by the tracker, `guest-history`) plus,
 * when signed in, the account's (`me/orders?live=1`). One store for the hub
 * and the live-order pill. Re-read when asked (a page mounts, the tab comes
 * back); the account's list at most once every 30 s.
 */
const ACCOUNT_EVERY_MS = 30_000;

class LiveOrders {
  orders = $state<LiveOrder[]>([]);
  /** The first read finished (the hub's section waits for it). */
  ready = $state(false);
  #account: AccountOrder[] = [];
  #accountAt = 0;
  #accountFor: string | null = null;
  #inFlight: Promise<void> | null = null;

  /** Re-read this device's list now, and the account's when stale. */
  refresh(force = false): Promise<void> {
    this.#merge();
    const userId = customer.user?.id ?? null;
    if (!userId) {
      this.#account = [];
      this.#accountFor = null;
      this.#merge();
      this.ready = customer.resolved;
      return Promise.resolve();
    }
    const fresh = this.#accountFor === userId && Date.now() - this.#accountAt < ACCOUNT_EVERY_MS;
    if (fresh && !force) {
      this.ready = true;
      return Promise.resolve();
    }
    this.#inFlight ??= fetchAccountOrders(storeClient(), { live: true, limit: 10 })
      .then((r) => {
        this.#account = r.orders;
        this.#accountAt = Date.now();
        this.#accountFor = userId;
      })
      .catch(() => {
        // The device's own list still shows; the next refresh retries.
      })
      .finally(() => {
        this.#inFlight = null;
        this.#merge();
        this.ready = true;
      });
    return this.#inFlight;
  }

  /** The tracker saw this order: keep it on the device (or drop it once closed). */
  track(order: TrackedOrder, token: string): void {
    if (!order.business) return;
    rememberGuestOrder(browserStorage(), {
      token,
      slug: order.business.slug,
      businessName: order.business.name,
      number: order.callNumber || order.orderNumber,
      status: order.status,
      orderType: order.orderType,
      estimatedReadyAt: order.estimatedReadyAt,
      placedAt: Date.parse(order.createdAt) || Date.now(),
    });
    this.#merge();
  }

  #merge(): void {
    this.orders = mergeLiveOrders(readGuestOrders(browserStorage()), this.#account);
  }
}

export const liveOrders = new LiveOrders();
