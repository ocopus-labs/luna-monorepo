/**
 * RX-20 (retail-erp-plan §6 lane T, retail-plan R10): line discounts.
 *
 * A line discount comes off one line before anything else: before the
 * order's discount, the loyalty points, the service charge and the tax.
 *
 *   gross line    = (unit price + options) × quantity     (`totalPrice`)
 *   line discount = a percentage of the gross line (at most 100 %), or a
 *                   fixed amount off the line (never more than the line),
 *                   to the paisa
 *   net line      = gross line − line discount
 *
 * `priceOrder` prices every line on its net amount, so the order discount
 * is a share of the net subtotal, the TAX-1 slab is tested on the per-unit
 * value after the line discount (₹2,800 less 15 % is ₹2,380 a piece: 5 %),
 * and a TAX-2 inclusive line is back-calculated from its net amount. An
 * order with no line discount prices byte-for-byte as before RX-20.
 *
 * The order line keeps its gross `totalPrice` and records the discount as
 * `lineDiscount: { type, value, amount }`; every re-price works the amount
 * out again from `type` and `value` against the line's gross amount.
 *
 * The STAFF cap (20 %, `STAFF_MAX_DISCOUNT_PERCENT`) and the manager
 * approval apply to everything taken off the bill: with any line discount
 * the bill's discounts are judged as one fixed discount (line discounts +
 * the order discount) on the gross subtotal (`billDiscountForApproval`), the
 * same figure online (`DISCOUNT_REQUIRES_MANAGER`, the manager approval
 * token) and offline (`offlineDiscountVerdict`, the device-PIN approval).
 * Without a line discount nothing changes: the order discount is judged on
 * its own, as before.
 *
 * Pure; the API, the devices and the hub all price with it.
 */

import type { OrderDiscountType } from './orders';
import { linePromotionAmount, type PromotedLine } from './pricing-promotions';

/** A discount on one line, as the till sends it. */
export interface LineDiscount {
  type: OrderDiscountType;
  /** Percent (0–100) or an amount off the line, in the business currency. */
  value: number;
}

/** A line discount as an order line stores it: what it took off, too. */
export interface AppliedLineDiscount extends LineDiscount {
  /** What came off the line, to the paisa (≤ the gross line). */
  amount: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A usable line discount (a known type and a positive value), or null. */
export function normalizeLineDiscount(
  d: { type?: unknown; value?: unknown } | null | undefined,
): LineDiscount | null {
  if (!d || typeof d !== 'object') return null;
  if (d.type !== 'percentage' && d.type !== 'fixed') return null;
  const value = Number(d.value);
  if (!Number.isFinite(value) || !(value > 0)) return null;
  return { type: d.type, value };
}

/**
 * What a line discount takes off a gross line: a percentage (capped at
 * 100 %) or the fixed value, never more than the line, never below 0, to the
 * paisa. No (or an unusable) discount takes nothing off.
 */
export function lineDiscountAmount(
  gross: number,
  discount: { type?: unknown; value?: unknown } | null | undefined,
): number {
  const d = normalizeLineDiscount(discount);
  const line = round2(Math.max(0, Number(gross) || 0));
  if (!d || line === 0) return 0;
  const raw = d.type === 'percentage' ? (line * Math.min(100, d.value)) / 100 : d.value;
  return round2(Math.min(Math.max(0, raw), line));
}

/** The line discount an order line records, or undefined when there is none. */
export function appliedLineDiscount(
  gross: number,
  discount: { type?: unknown; value?: unknown } | null | undefined,
): AppliedLineDiscount | undefined {
  const d = normalizeLineDiscount(discount);
  if (!d) return undefined;
  return { ...d, amount: lineDiscountAmount(gross, d) };
}

/**
 * Why a submitted line discount can't be taken, or null when it can: a
 * percentage above 100, a fixed amount above the line, a negative or
 * non-numeric value. The API refuses these with 400 `LINE_DISCOUNT_INVALID`;
 * a device clamps (an offline sale is never refused for its discount).
 */
export function lineDiscountProblem(
  gross: number,
  discount: { type?: unknown; value?: unknown } | null | undefined,
): 'type' | 'value' | 'above_100' | 'above_line' | null {
  if (discount === null || discount === undefined) return null;
  if (discount.type !== 'percentage' && discount.type !== 'fixed') return 'type';
  const value = Number(discount.value);
  if (!Number.isFinite(value) || value < 0) return 'value';
  if (discount.type === 'percentage' && value > 100) return 'above_100';
  if (discount.type === 'fixed' && value > round2(Math.max(0, Number(gross) || 0)) + 0.001) {
    return 'above_line';
  }
  return null;
}

/**
 * A line as far as its discount is concerned: the gross amount, what RX-21
 * schemes took off it (`promotions`, stored by the last pricing) and its
 * own discount, which is on what the schemes left.
 */
export interface DiscountableLine extends PromotedLine {
  totalPrice: number;
  lineDiscount?: { type?: unknown; value?: unknown } | null;
}

/** RX-21: the line after its schemes, before its own discount (to the paisa). */
export function linePromotedAmount(l: DiscountableLine): number {
  return round2(Math.max(0, round2(Math.max(0, Number(l.totalPrice) || 0)) - linePromotionAmount(l)));
}

/** RX-21: what the line's own discount takes off (on the value after its schemes). */
export function lineOwnDiscount(l: DiscountableLine): number {
  return lineDiscountAmount(linePromotedAmount(l), l.lineDiscount);
}

/** RX-21: Σ what schemes took off the lines, to the paisa. */
export function promotionTotal(lines: ReadonlyArray<DiscountableLine>): number {
  return round2(lines.reduce((s, l) => s + linePromotionAmount(l), 0));
}

/** The line's net amount: gross less its schemes and its own discount. */
export function netLineAmount(l: DiscountableLine): number {
  return round2(linePromotedAmount(l) - lineOwnDiscount(l));
}

/** Σ gross lines, to the paisa. */
export function grossSubtotal(lines: ReadonlyArray<DiscountableLine>): number {
  return round2(lines.reduce((s, l) => s + round2(Math.max(0, Number(l.totalPrice) || 0)), 0));
}

/** Σ line discounts, to the paisa (RX-21: each on the line after its schemes). */
export function lineDiscountTotal(lines: ReadonlyArray<DiscountableLine>): number {
  return round2(lines.reduce((s, l) => s + lineOwnDiscount(l), 0));
}

/**
 * Σ net lines (gross less each line's schemes and its own discount): the
 * subtotal the order discount, the coupon and the points are a share of.
 */
export function netSubtotal(lines: ReadonlyArray<DiscountableLine>): number {
  return round2(grossSubtotal(lines) - promotionTotal(lines) - lineDiscountTotal(lines));
}

/**
 * RX-21: Σ lines after schemes, before any discount: the bill as the price
 * rules make it, which the STAFF cap judges discounts against.
 */
export function promotedSubtotal(lines: ReadonlyArray<DiscountableLine>): number {
  return round2(grossSubtotal(lines) - promotionTotal(lines));
}

/** Whether any line carries a usable discount. */
export function hasLineDiscounts(lines: ReadonlyArray<DiscountableLine>): boolean {
  return lines.some((l) => normalizeLineDiscount(l.lineDiscount) !== null);
}

/**
 * The bill's discounts as the STAFF cap and the manager approval judge them.
 *
 * - No line discount: the order discount and the (net = gross) subtotal,
 *   unchanged, so every existing approval keeps working exactly as before.
 * - With line discounts: one `fixed` discount of Σ line discounts + what the
 *   order discount takes off the net subtotal, on the gross subtotal. A 10 %
 *   line discount and a 15 % order discount is 23.5 % of the bill: above the
 *   STAFF 20 %.
 *
 * Null when nothing comes off the bill.
 */
export function billDiscountForApproval(
  lines: ReadonlyArray<DiscountableLine>,
  discount: { type: OrderDiscountType; value: number } | null | undefined,
): { discount: { type: OrderDiscountType; value: number }; subtotal: number } | null {
  // RX-21: schemes are price rules, never a staff discount: the cap judges
  // the discounts on the bill after schemes (Σ gross lines without any).
  const gross = promotedSubtotal(lines);
  if (!hasLineDiscounts(lines)) {
    return discount ? { discount: { type: discount.type, value: Number(discount.value) }, subtotal: gross } : null;
  }
  const net = netSubtotal(lines);
  let orderOff = 0;
  if (discount) {
    const value = Math.max(0, Number(discount.value) || 0);
    const raw = discount.type === 'percentage' ? (net * Math.min(100, value)) / 100 : value;
    orderOff = round2(Math.min(Math.max(0, raw), net));
  }
  const value = round2(lineDiscountTotal(lines) + orderOff);
  if (!(value > 0)) return null;
  return { discount: { type: 'fixed', value }, subtotal: gross };
}
