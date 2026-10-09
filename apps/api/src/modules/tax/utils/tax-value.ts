import { Prisma } from '@prisma/client';
import type { TaxBreakdown } from '../interfaces';

/**
 * Money from order pricing JSON, as the GST return and the credit notes read
 * it (BE-FIN-06): the taxable value is what the tax was computed on, never
 * the pre-discount subtotal. `Decimal` throughout.
 */

export type Dec = Prisma.Decimal;
export const ZERO = (): Dec => new Prisma.Decimal(0);

/** A money value from order JSON (number, numeric string) as a Decimal; junk is 0. */
export function dec(value: unknown): Dec {
  if (value instanceof Prisma.Decimal) return value;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return ZERO();
  return new Prisma.Decimal(String(n));
}

/** Rounded to the paisa, half up, as a number for the response. */
export const money = (d: Dec): number =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();

/** The pricing keys the return reads (`tax/utils/order-pricing.ts`). */
export interface PricingForReturn {
  subtotal?: unknown;
  discountAmount?: unknown;
  /** Legacy key some old rows carry instead of `discountAmount`. */
  discount?: unknown;
  serviceCharge?: unknown;
  taxRate?: unknown;
  taxAmount?: unknown;
  total?: unknown;
  taxBreakdown?: TaxBreakdown;
}

export const pricingOf = (raw: unknown): PricingForReturn =>
  raw && typeof raw === 'object' ? raw : {};

export const breakdownItems = (p: PricingForReturn) =>
  Array.isArray(p.taxBreakdown?.items) ? p.taxBreakdown.items : [];

/**
 * Taxable value of an order: what its tax was computed on (BE-FIN-06). The
 * breakdown's per-line taxable values when there is a breakdown, else
 * `subtotal − discount + service charge`.
 */
export function orderTaxableValue(raw: unknown): Dec {
  const p = pricingOf(raw);
  const items = breakdownItems(p);
  if (items.length > 0) {
    return items.reduce((s, i) => s.plus(dec(i.taxableValue)), ZERO());
  }
  const discount = dec(p.discountAmount ?? p.discount);
  const value = dec(p.subtotal).minus(discount).plus(dec(p.serviceCharge));
  return value.isNegative() ? ZERO() : value;
}

/** Tax and its components (CGST/SGST/IGST/…) on an order. */
export function orderTax(raw: unknown): {
  total: Dec;
  components: Record<string, Dec>;
} {
  const p = pricingOf(raw);
  const components: Record<string, Dec> = {};
  for (const [name, amount] of Object.entries(
    p.taxBreakdown?.componentTotals ?? {},
  )) {
    components[name] = dec(amount);
  }
  return { total: dec(p.taxAmount), components };
}
