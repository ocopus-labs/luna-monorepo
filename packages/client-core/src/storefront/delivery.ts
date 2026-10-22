import { unwrap } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';

/**
 * "Can you deliver here?" for the guest's address sheet (CX7, plan §4.8,
 * §6.1): `POST public/business/:slug/delivery/check` with the pin under the
 * map (and the cart's items subtotal), answered from the same bands, zones
 * and delivery hours as the quote. The quote stays the price of record; this
 * only explains.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export interface DeliveryCheck {
  readonly serviceable: boolean;
  /** `DELIVERY_OUT_OF_ZONE`, `DELIVERY_CLOSED`, `ORDER_TYPE_NOT_ACCEPTED`, … when not. */
  readonly reason: string | null;
  /** The fee before GST (0 when the cart already gets free delivery). */
  readonly fee: number | null;
  readonly minOrder: number | null;
  /** How much the cart is short of the minimum, when a subtotal was sent. */
  readonly shortBy: number | null;
  readonly freeDelivery: boolean;
  readonly freeAbove: number | null;
  readonly eta: { readonly from: string; readonly to: string } | null;
  /** Straight-line km to the outlet, one decimal ("Pickup is 2.4 km away"). */
  readonly pickupDistanceKm: number | null;
  readonly acceptsTakeaway: boolean;
  /** When delivery opens again (DELIVERY_CLOSED), else null. */
  readonly nextOpenAt: string | null;
  readonly currency: string;
}

export function parseDeliveryCheck(raw: unknown): DeliveryCheck {
  const r = obj(raw);
  const from = strOrNull(r.etaFrom);
  const to = strOrNull(r.etaTo);
  return {
    serviceable: r.serviceable === true,
    reason: strOrNull(r.reason),
    fee: numOrNull(r.fee),
    minOrder: numOrNull(r.minOrder),
    shortBy: numOrNull(r.shortBy),
    freeDelivery: r.freeDelivery === true,
    freeAbove: numOrNull(r.freeAbove),
    eta: from && to ? { from, to } : null,
    pickupDistanceKm: numOrNull(r.pickupDistanceKm),
    acceptsTakeaway: r.acceptsTakeaway !== false,
    nextOpenAt: strOrNull(obj(r.details).nextOpenAt),
    currency: typeof r.currency === 'string' && r.currency ? r.currency : 'INR',
  };
}

export async function checkDelivery(
  c: PolicyClient,
  slug: string,
  body: { lat: number; lng: number; subtotal?: number },
  signal?: AbortSignal,
): Promise<DeliveryCheck> {
  return parseDeliveryCheck(
    await unwrap(
      c.api.POST('/api/v1/public/business/{slug}/delivery/check', {
        params: { path: { slug } },
        body,
        signal,
      }),
    ),
  );
}

/**
 * The guest's chosen delivery spot on one business (CX7, the "Deliver to"
 * chip): the pin (the truth for the rider) and the address lines the guest
 * typed, plus the saved address it came from. Kept on this device per
 * business, so the menu, cart and checkout agree and a reload keeps it.
 */
export interface DeliverySpot {
  readonly pin: { readonly lat: number; readonly lng: number };
  readonly line1: string;
  readonly line2: string;
  readonly landmark: string;
  readonly city: string;
  readonly state: string;
  readonly pincode: string;
  /** "Home", "Work", … (saved addresses), else null. */
  readonly label: string | null;
  /** The saved address it came from (signed in), else null. */
  readonly addressId: string | null;
}

const SPOT_VERSION = 1;

export function parseDeliverySpot(raw: unknown): DeliverySpot | null {
  const r = obj(raw);
  if (r.v !== SPOT_VERSION) return null;
  const pin = obj(r.pin);
  const lat = numOrNull(pin.lat);
  const lng = numOrNull(pin.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : '');
  return {
    pin: { lat, lng },
    line1: s(r.line1),
    line2: s(r.line2),
    landmark: s(r.landmark),
    city: s(r.city),
    state: s(r.state),
    pincode: s(r.pincode),
    label: strOrNull(r.label),
    addressId: strOrNull(r.addressId),
  };
}

export function serializeDeliverySpot(spot: DeliverySpot): string {
  return JSON.stringify({ v: SPOT_VERSION, ...spot });
}

const spotKey = (slug: string) => ({ ...STORAGE_KEYS.storeDeliverySpot, name: `${STORAGE_KEYS.storeDeliverySpot.name}:${slug}` });

/** The saved spot for one business on this device (`STORAGE_KEYS.storeDeliverySpot`). */
export function deliverySpotStore(areas: StorageAreas, slug: string) {
  const def = spotKey(slug);
  return {
    read: (): DeliverySpot | null => parseDeliverySpot(readStored<unknown>(areas, def)),
    write: (spot: DeliverySpot): void => writeStored(areas, def, { v: SPOT_VERSION, ...spot }),
    clear: (): void => removeStored(areas, def),
  };
}

/** Forget every business's spot on this device (customer sign-out). */
export function forgetDeliverySpots(areas: StorageAreas): void {
  const prefix = `device:${STORAGE_KEYS.storeDeliverySpot.name}:`;
  const store = areas.local;
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k?.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) store.removeItem(k);
  } catch {
    /* storage blocked */
  }
}

/**
 * The delivery fee to show beside "We deliver here": the quote's when the
 * cart has one (it is the price of record, after the coupon and the
 * free-above rule), else the check's. `free` true = "Free delivery".
 */
export function deliveryFeeShown(
  check: Pick<DeliveryCheck, 'fee' | 'freeDelivery'> | null,
  quoteDelivery: { fee: number; feeWaived: boolean; freeAboveApplied: boolean } | null | undefined,
): { free: boolean; fee: number | null } {
  if (quoteDelivery) {
    const free = quoteDelivery.feeWaived || quoteDelivery.freeAboveApplied || !(quoteDelivery.fee > 0);
    return { free, fee: free ? 0 : quoteDelivery.fee };
  }
  if (!check) return { free: false, fee: null };
  const free = check.freeDelivery || check.fee === 0;
  return { free, fee: free ? 0 : check.fee };
}

/** The chip's words: the label, else the first line, else the pin's area. */
export function deliverySpotTitle(spot: DeliverySpot): string {
  return spot.label || spot.line1 || [spot.city, spot.pincode].filter(Boolean).join(' ');
}

/** The spot's address lines have enough to deliver (the rider has the pin). */
export function deliverySpotComplete(spot: DeliverySpot | null): boolean {
  return !!spot && !!spot.line1.trim() && !!spot.city.trim() && /^\d{6}$/.test(spot.pincode.trim());
}
