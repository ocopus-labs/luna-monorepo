import {
  ApiError,
  browserStorage,
  checkDelivery,
  deliverySpotStore,
  type DeliveryCheck,
  type DeliverySpot,
} from '@ocopus/client-core';
import type { CartState } from './cart-state.svelte';
import { storeClient } from './customer.svelte';

/**
 * Where this guest wants delivery on one business (CX7, plan §4.8, §6.1):
 * the "Deliver to" chip, the cart and checkout all read this one spot. It is
 * kept on this device per business (no account needed); a signed-in guest's
 * saved address fills it. The cart quotes with its pin. `check` is the
 * server's answer for it (serviceable, fee, ETA, pickup distance), refreshed
 * when the spot changes and (from the business layout) when the cart's items
 * total does; the quote stays the price of record.
 */
export class DeliverySpotState {
  spot = $state<DeliverySpot | null>(null);
  check = $state<DeliveryCheck | null>(null);
  checkStatus = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  /** The address sheet is open (any page under the business). */
  sheetOpen = $state(false);

  #seq = 0;

  constructor(
    private readonly slug: string,
    private readonly cart: CartState,
  ) {}

  /** Read the saved spot (browser only) and quote with its pin. */
  init(): void {
    this.spot = deliverySpotStore(browserStorage(), this.slug).read();
    if (this.spot) {
      this.cart.setDeliveryLocation(this.spot.pin);
      void this.refresh();
    }
  }

  set(spot: DeliverySpot): void {
    this.spot = spot;
    deliverySpotStore(browserStorage(), this.slug).write(spot);
    this.cart.setDeliveryLocation(spot.pin);
    void this.refresh();
  }

  clear(): void {
    this.spot = null;
    this.check = null;
    this.checkStatus = 'idle';
    deliverySpotStore(browserStorage(), this.slug).clear();
    this.cart.setDeliveryLocation(null);
  }

  /** The server's answer for the saved spot with the cart's items total. */
  async refresh(): Promise<void> {
    const spot = this.spot;
    if (!spot) return;
    const seq = ++this.#seq;
    this.checkStatus = 'loading';
    try {
      const subtotal = this.cart.quote?.pricing.subtotal ?? this.cart.roughSubtotal;
      const next = await checkDelivery(storeClient(), this.slug, {
        lat: spot.pin.lat,
        lng: spot.pin.lng,
        ...(subtotal > 0 && { subtotal }),
      });
      if (seq !== this.#seq) return;
      this.check = next;
      this.checkStatus = 'ready';
    } catch (err) {
      if (seq !== this.#seq) return;
      // A throttled check keeps the last answer; anything else says so.
      this.checkStatus = err instanceof ApiError && err.status === 429 && this.check ? 'ready' : 'error';
    }
  }
}
