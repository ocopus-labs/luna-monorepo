/**
 * RX-71 (K6): the starter item library's shapes. Pure data, browser-safe.
 * See `./index.ts` for what it is and `docs/tax/starter-library-gst.md` for
 * the rate sources.
 */

/**
 * Every GST rate in force in India from 22 Sep 2025 (GST 2.0): Nil, the
 * special rates (0.25% rough stones, 1.5% cut diamonds, 3% gold and silver),
 * the two standard slabs (5%, 18%) and the demerit rate (40%). The library
 * itself only uses 0, 5, 18 and 40.
 */
export const GST_INDIA_RATES = [0, 0.25, 1.5, 3, 5, 18, 40] as const;
export type GstIndiaRate = (typeof GST_INDIA_RATES)[number];

/**
 * How an item is sold. `weight` and `volume` items are priced per `unit`
 * (kg, litre); until RX-73 adds decimal quantities the till sells them in
 * whole units, so the library names a pack size wherever shops sell one.
 */
export const STARTER_SOLD_BY = ['unit', 'weight', 'volume'] as const;
export type StarterSoldBy = (typeof STARTER_SOLD_BY)[number];

export const STARTER_UNITS = [
  'pc',
  'pack',
  'pair',
  'kg',
  'l',
  'm',
  'strip',
  'bottle',
  'box',
  'cup',
  'plate',
  'set',
] as const;
export type StarterUnit = (typeof STARTER_UNITS)[number];

/**
 * A rate that depends on the sale value of each piece, not on the item:
 * the item's `gst` is the rate at or below the threshold, and the API's
 * tax-rule engine (`pricing-tax-rules.ts`, `IN_GST_V1`) re-rates every
 * sale by its per-unit value. Never a reason to store a second rate.
 */
export const STARTER_VALUE_RULES = {
  /** Ch. 61 / 62 / 63: 5% up to ₹2,500 a piece, 18% above (Notification 9/2025-CT(Rate)). */
  'apparel-2500': { threshold: 2500, low: 5, high: 18, per: 'piece' },
  /** 6401–6405: 5% up to ₹2,500 a pair, 18% above. */
  'footwear-2500': { threshold: 2500, low: 5, high: 18, per: 'pair' },
} as const;
export type StarterValueRule = keyof typeof STARTER_VALUE_RULES;

/**
 * A caveat the picker shows beside the rate. `loose-nil`: Nil when sold
 * loose, 5% only when pre-packaged and labelled (the library's default,
 * because shops sell packs). `no-itc`: a restaurant service at 5% without
 * input tax credit (18% with ITC in a hotel with rooms above ₹7,500).
 */
export const STARTER_NOTES = ['loose-nil', 'no-itc', 'mrp'] as const;
export type StarterNote = (typeof STARTER_NOTES)[number];

export interface StarterNames {
  /** English: the stored name. */
  readonly name: string;
  /** Hindi and Marathi: stored as the item's or category's `translations`. */
  readonly hi: string;
  readonly mr: string;
}

export interface StarterAxis {
  readonly key: 'size' | 'colour' | 'waist';
  readonly values: readonly string[];
}

export interface StarterItem extends StarterNames {
  /** Stable across versions and unique across the library (`<pack>.<slug>`). */
  readonly id: string;
  /** The pack category's key. */
  readonly category: string;
  /** HSN (goods) or SAC (services), digits only, 4–8 long. */
  readonly hsn: string;
  /** The GST rate the item is created with (for a value rule: the low side). */
  readonly gst: GstIndiaRate;
  readonly valueRule?: StarterValueRule;
  readonly note?: StarterNote;
  readonly unit: StarterUnit;
  readonly soldBy: StarterSoldBy;
  /** Apparel: size (and waist) axes, made into variants after the item. */
  readonly axes?: readonly StarterAxis[];
  /** The source group in `STARTER_GST_SOURCES` the rate comes from. */
  readonly source: string;
}

export interface StarterCategory extends StarterNames {
  readonly key: string;
}

export const STARTER_PACK_IDS = [
  'kirana',
  'apparel',
  'pharmacy',
  'cafe',
  'restaurant',
  'electronics',
  'stationery',
] as const;
export type StarterPackId = (typeof STARTER_PACK_IDS)[number];

export interface StarterPack extends StarterNames {
  readonly id: StarterPackId;
  readonly categories: readonly StarterCategory[];
  readonly items: readonly StarterItem[];
}

/** A rate's legal basis: the notification entry and a link to its text. */
export interface StarterGstSource {
  readonly basis: string;
  readonly url: string;
}
