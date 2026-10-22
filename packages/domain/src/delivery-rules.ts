/**
 * Delivery rules beyond zones (consumer-pages-plan v2 §4.7, §4.12, §6.3,
 * CX5): distance bands from the outlet's pin, the owner's delivery settings
 * (free above, COD rules, delivery hours) and the COD decision. Pure, so the
 * API (which decides) and the web (which explains) agree.
 */

import type { LatLng } from './delivery';

// ── Distance bands ─────────────────────────────────────────────────────

/** At most this many bands per business (plan §6.3). */
export const DELIVERY_BANDS_MAX = 6;

/** The farthest a band may reach, in km. */
export const DELIVERY_BAND_MAX_KM = 50;

/** Mean Earth radius (IUGG), km. */
const EARTH_RADIUS_KM = 6371.0088;

/**
 * Straight-line (great-circle) distance in km between two pins, by the
 * haversine formula. Bands are matched on this from the outlet's pin, so
 * there is no routing API and the server and the web agree (§4.7).
 */
export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A band as matched: "up to `maxKm` km: fee, minimum order, +minutes". */
export interface DeliveryBandLike {
  readonly id: string;
  readonly maxKm: number;
  readonly isActive?: boolean;
}

/**
 * The band for a distance: the nearest active band whose reach covers it
 * (`distanceKm <= maxKm`; a point exactly on a band's edge belongs to that
 * band, not the next). Null beyond the last band.
 */
export function matchDeliveryBand<T extends DeliveryBandLike>(bands: readonly T[], distanceKm: number): T | null {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) return null;
  let best: T | null = null;
  for (const band of bands) {
    if (band.isActive === false) continue;
    if (!(band.maxKm > 0) || distanceKm > band.maxKm) continue;
    if (!best || band.maxKm < best.maxKm) best = band;
  }
  return best;
}

export type BandProblem = 'too_many' | 'bad_distance' | 'not_increasing';

/**
 * The first problem with a band list as the owner saves it (in order), or
 * null: at most {@link DELIVERY_BANDS_MAX}, each reach in (0, 50] km, reaches
 * strictly increasing.
 */
export function bandsProblem(bands: readonly { maxKm: number }[]): BandProblem | null {
  if (bands.length > DELIVERY_BANDS_MAX) return 'too_many';
  let last = 0;
  for (const b of bands) {
    if (!Number.isFinite(b.maxKm) || b.maxKm <= 0 || b.maxKm > DELIVERY_BAND_MAX_KM) return 'bad_distance';
    if (b.maxKm <= last) return 'not_increasing';
    last = b.maxKm;
  }
  return null;
}

export const BAND_PROBLEM_MESSAGES: Readonly<Record<BandProblem, string>> = {
  too_many: `You can have at most ${DELIVERY_BANDS_MAX} distance bands.`,
  bad_distance: `Each band reaches more than 0 and at most ${DELIVERY_BAND_MAX_KM} km.`,
  not_increasing: 'Each band must reach farther than the one before it.',
};

// ── Delivery settings ──────────────────────────────────────────────────

/**
 * `settings.ordering.onlineOrdering.delivery`: the owner's delivery rules
 * beyond zones and bands. Money as numbers in the business currency.
 */
export interface DeliverySettings {
  /** Free delivery when the order (after coupon) reaches this; null = never. */
  freeAbove: number | null;
  /** Cash on delivery only up to this order total; null = no cap. */
  codCap: number | null;
  /** Cash on delivery needs a signed-in account with this phone verified. */
  codNeedsVerifiedPhone: boolean;
  /** A guest's first delivery order here must be paid online. */
  firstOrderPrepaid: boolean;
  /** Where "pay on delivery / pickup" is offered at all. */
  codFor: { delivery: boolean; takeaway: boolean };
  /**
   * Delivery hours in the business-hours shape (`{ monday: {open, close,
   * closed?}, … }`), in the outlet's timezone; null = the business hours.
   */
  windows: Record<string, unknown> | null;
  /** Send the rider link by SMS (needs DLT; CX7). */
  riderSms: boolean;
  /** Riders may share live location (they still opt in per delivery). */
  liveLocation: boolean;
}

export const DEFAULT_DELIVERY_SETTINGS: DeliverySettings = {
  freeAbove: null,
  codCap: 2000,
  codNeedsVerifiedPhone: true,
  firstOrderPrepaid: false,
  codFor: { delivery: true, takeaway: true },
  windows: null,
  riderSms: false,
  liveLocation: true,
};

/** Stored delivery settings over the defaults; never throws. */
export function deliverySettingsOf(raw: unknown): DeliverySettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_DELIVERY_SETTINGS;
  const money = (v: unknown, fallback: number | null): number | null => {
    if (v === null) return null;
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : fallback;
  };
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  const codFor = s.codFor && typeof s.codFor === 'object' ? (s.codFor as Record<string, unknown>) : {};
  return {
    freeAbove: 'freeAbove' in s ? money(s.freeAbove, d.freeAbove) : d.freeAbove,
    codCap: 'codCap' in s ? money(s.codCap, d.codCap) : d.codCap,
    codNeedsVerifiedPhone: bool(s.codNeedsVerifiedPhone, d.codNeedsVerifiedPhone),
    firstOrderPrepaid: bool(s.firstOrderPrepaid, d.firstOrderPrepaid),
    codFor: {
      delivery: bool(codFor.delivery, d.codFor.delivery),
      takeaway: bool(codFor.takeaway, d.codFor.takeaway),
    },
    windows:
      s.windows && typeof s.windows === 'object' && !Array.isArray(s.windows)
        ? (s.windows as Record<string, unknown>)
        : null,
    riderSms: bool(s.riderSms, d.riderSms),
    liveLocation: bool(s.liveLocation, d.liveLocation),
  };
}

/**
 * Whether the free-delivery threshold covers this amount: the items after
 * the coupon (before tax), so a coupon can't buy free delivery the cart no
 * longer earns.
 */
export function freeDeliveryApplies(freeAbove: number | null, amount: number): boolean {
  return freeAbove !== null && freeAbove > 0 && Number.isFinite(amount) && amount >= freeAbove;
}

// ── Cash on delivery ───────────────────────────────────────────────────

/** Why "pay on delivery / pickup" is refused for an order. */
export type CodRefusal = 'cod_off' | 'above_cap' | 'needs_verified_phone' | 'first_order_prepaid';

export interface CodCheckInput {
  readonly orderType: string;
  /** The order total the guest would pay in cash. */
  readonly total: number;
  /** A signed-in account whose verified phone is the checkout phone. */
  readonly verifiedPhone: boolean;
  /** True/false when known; undefined when not known yet (a guest's quote). */
  readonly isFirstOrder: boolean | undefined;
}

/**
 * The COD rules (plan §4.12), in the order a guest can act on them: off for
 * the order type, then (delivery only) the cap, the verified-phone rule and
 * the first-order rule. Pickup cash is paid at the counter, so only its
 * on/off switch applies. `isFirstOrder` undefined passes the first-order
 * rule (checkout decides it once the phone is known).
 */
export function codRefusal(settings: DeliverySettings, input: CodCheckInput): CodRefusal | null {
  if (input.orderType === 'takeaway') return settings.codFor.takeaway ? null : 'cod_off';
  if (input.orderType !== 'delivery') return null;
  if (!settings.codFor.delivery) return 'cod_off';
  if (settings.codCap !== null && input.total > settings.codCap) return 'above_cap';
  if (settings.codNeedsVerifiedPhone && !input.verifiedPhone) return 'needs_verified_phone';
  if (settings.firstOrderPrepaid && input.isFirstOrder === true) return 'first_order_prepaid';
  return null;
}

/** The API error code for each refusal (in `ERROR_CODES`). */
export const COD_REFUSAL_CODES = {
  cod_off: 'COD_NOT_AVAILABLE',
  above_cap: 'COD_ABOVE_CAP',
  needs_verified_phone: 'COD_NEEDS_VERIFIED_PHONE',
  first_order_prepaid: 'COD_FIRST_ORDER_PREPAID',
} as const satisfies Readonly<Record<CodRefusal, string>>;

export const COD_REFUSAL_MESSAGES: Readonly<Record<CodRefusal, string>> = {
  cod_off: 'Pay on delivery isn’t available for this order. Please pay online.',
  above_cap: 'Orders above the cash limit need to be paid online.',
  needs_verified_phone: 'Sign in with your phone number to pay on delivery, or pay online.',
  first_order_prepaid: 'Your first delivery order here needs to be paid online.',
};
