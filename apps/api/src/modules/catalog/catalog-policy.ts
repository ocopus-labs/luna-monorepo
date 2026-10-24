import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * CAT-8 (foundations plan §3.2, franchise-plan §2.4): the brand catalog's
 * override policy, enforced server-side on every outlet override write.
 *
 * - `price_policy` `free`: an outlet sets any price; `band` ± `price_band_pct`
 *   %: an outlet price must lie within the band around the **brand** price
 *   (edges inclusive, exact decimal arithmetic); `locked`: no price override.
 * - `locked_fields`: brand fields an outlet may not override. Overrides can
 *   only carry `price`, `hidden` and `sortOrder` (plus availability, which is
 *   always the outlet's and can't be locked), so those three are enforced
 *   here; the rest (`name`, `description`, …) are read-only at an outlet by
 *   construction (an outlet can't write brand rows at all) and are recorded
 *   for the web screens (F8).
 */

export const PRICE_POLICIES = ['free', 'band', 'locked'] as const;
export type PricePolicy = (typeof PRICE_POLICIES)[number];

/** Fields a brand may lock. `isAvailable` is not one: always the outlet's. */
export const LOCKABLE_FIELDS = [
  'name',
  'description',
  'image',
  'taxCategory',
  'modifiers',
  'sku',
  'barcode',
  'price',
  'hidden',
  'sortOrder',
] as const;
export type LockableField = (typeof LOCKABLE_FIELDS)[number];

/** §9 Q7 / F7 Q6: free prices, brand identity fields locked. */
export const DEFAULT_LOCKED_FIELDS: readonly LockableField[] = [
  'name',
  'description',
  'image',
  'taxCategory',
  'modifiers',
  'sku',
  'barcode',
];

/** The override fields a lock applies to (the rest have no override column). */
export const OVERRIDE_LOCKABLE = ['price', 'hidden', 'sortOrder'] as const;

export interface BrandPolicy {
  pricePolicy: PricePolicy;
  /** Decimal string (e.g. "10.00"); set only for `band`. */
  priceBandPct: string | null;
  lockedFields: string[];
}

/** What an outlet override write asks to change (absent = untouched). */
export interface OverrideFields {
  price?: string | null;
  isAvailable?: boolean | null;
  hidden?: boolean;
  sortOrder?: number | null;
}

/** The inclusive band around `brandPrice` (exact decimals). */
export function priceBand(
  brandPrice: string,
  pct: string,
): { min: Prisma.Decimal; max: Prisma.Decimal } {
  const base = new Prisma.Decimal(brandPrice);
  const f = new Prisma.Decimal(pct).dividedBy(100);
  return {
    min: base.times(new Prisma.Decimal(1).minus(f)),
    max: base.times(new Prisma.Decimal(1).plus(f)),
  };
}

function locked(field: string): ConflictException {
  return new ConflictException({
    code: 'CATALOG_OVERRIDE_LOCKED',
    message:
      field === 'price'
        ? 'Your brand sets this price. Outlets can’t change it.'
        : 'Your brand locks this setting. Outlets can’t change it.',
    details: { field },
  });
}

/**
 * Throws unless `fields` is allowed by `policy` for a target whose brand
 * price is `brandPrice`. Clearing a field (`null`, `hidden: false`) is always
 * allowed: it returns the target to the brand's value. Availability is
 * always allowed.
 */
export function assertOverrideAllowed(
  policy: BrandPolicy,
  brandPrice: string,
  fields: OverrideFields,
): void {
  const lockedSet = new Set(policy.lockedFields);
  if (fields.price !== undefined && fields.price !== null) {
    if (policy.pricePolicy === 'locked' || lockedSet.has('price')) {
      throw locked('price');
    }
    if (policy.pricePolicy === 'band') {
      const pct = policy.priceBandPct ?? '0';
      const { min, max } = priceBand(brandPrice, pct);
      const p = new Prisma.Decimal(fields.price);
      if (p.lessThan(min) || p.greaterThan(max)) {
        throw new BadRequestException({
          code: 'CATALOG_PRICE_OUT_OF_BAND',
          // Shown in whole paise, inside the exact band (min up, max down).
          message: `Your brand allows prices within ${Number(pct)}% of ${brandPrice}: between ${min.toDecimalPlaces(2, Prisma.Decimal.ROUND_UP).toFixed(2)} and ${max.toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN).toFixed(2)}.`,
          details: {
            brandPrice,
            bandPct: pct,
            min: min.toString(),
            max: max.toString(),
          },
        });
      }
    }
  }
  if (fields.hidden === true && lockedSet.has('hidden')) throw locked('hidden');
  if (
    fields.sortOrder !== undefined &&
    fields.sortOrder !== null &&
    lockedSet.has('sortOrder')
  ) {
    throw locked('sortOrder');
  }
}

/**
 * A validated policy update (absent keys keep the stored value). Throws 400
 * on an unknown policy or field, a band without a percentage, or a lock on
 * availability.
 */
export function mergePolicy(
  current: BrandPolicy,
  patch: {
    pricePolicy?: string;
    priceBandPct?: number | null;
    lockedFields?: string[];
  },
): BrandPolicy {
  const pricePolicy = (patch.pricePolicy ?? current.pricePolicy) as PricePolicy;
  if (!(PRICE_POLICIES as readonly string[]).includes(pricePolicy)) {
    throw new BadRequestException(
      `pricePolicy must be one of ${PRICE_POLICIES.join(', ')}`,
    );
  }
  let pct =
    patch.priceBandPct === undefined
      ? current.priceBandPct
      : patch.priceBandPct === null
        ? null
        : new Prisma.Decimal(patch.priceBandPct).toFixed(2);
  if (pct !== null) {
    const d = new Prisma.Decimal(pct);
    if (d.isNegative() || d.greaterThan(100)) {
      throw new BadRequestException('priceBandPct must be between 0 and 100');
    }
  }
  if (pricePolicy === 'band' && pct === null) {
    throw new BadRequestException(
      'A price band needs priceBandPct (the allowed % either side of the brand price)',
    );
  }
  if (pricePolicy !== 'band') pct = null;
  const lockedFields = patch.lockedFields ?? current.lockedFields;
  const unknown = lockedFields.filter(
    (f) => !(LOCKABLE_FIELDS as readonly string[]).includes(f),
  );
  if (unknown.length) {
    throw new BadRequestException(
      `These fields can't be locked: ${unknown.join(', ')}${
        unknown.includes('isAvailable')
          ? ' (availability is always the outlet’s)'
          : ''
      }`,
    );
  }
  return {
    pricePolicy,
    priceBandPct: pct,
    lockedFields: [...new Set(lockedFields)].sort(),
  };
}

/** Database row → `BrandPolicy`. */
export function policyOf(row: {
  pricePolicy: string;
  priceBandPct: string | null;
  lockedFields: string[] | null;
}): BrandPolicy {
  return {
    pricePolicy: row.pricePolicy as PricePolicy,
    priceBandPct:
      row.priceBandPct === null
        ? null
        : new Prisma.Decimal(row.priceBandPct).toFixed(2),
    lockedFields: [...(row.lockedFields ?? [])].sort(),
  };
}

/**
 * An override price from the wire (a JSON number) as the exact 4-decimal
 * string the override column holds. Float noise from a client's arithmetic
 * (`0.1 + 0.2`) is the value it stands for; anything further from 4
 * decimals, negative or non-finite is a 400.
 */
export function overridePriceOf(
  v: number | null | undefined,
): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new BadRequestException(
      'An override price must be a non-negative amount',
    );
  }
  const r = Number(v.toFixed(4));
  // Float noise only: a few ulps of `v` (never as much as the 5e-5 a real
  // 5th decimal is away, at any price up to the column's limit).
  if (Math.abs(v - r) > Math.max(1e-9, Math.abs(v) * 8 * Number.EPSILON)) {
    throw new BadRequestException(
      'An override price can have at most 4 decimals',
    );
  }
  return new Prisma.Decimal(r).toFixed();
}
