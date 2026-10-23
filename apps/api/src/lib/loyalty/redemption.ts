import { Prisma } from '@prisma/client';

/**
 * Pure loyalty arithmetic (customers-brief §8, §12.1): the redemption cap and
 * value, the earn base and points, the refund fraction and the promotion
 * pick. No Prisma calls, no clocks: the services feed these.
 *
 * Money is exact to the paisa through `Prisma.Decimal` (no float `* 100`
 * rounding); points are integers.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

/** Round to 2 dp, half up, and hand back a plain number for JSON pricing. */
export function money2(v: Prisma.Decimal.Value): number {
  return D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

/** Value of `points` at `rate` (currency per point), to the paisa. */
export function redemptionValue(points: number, rate: number): number {
  if (!Number.isInteger(points) || points <= 0 || !(rate > 0)) return 0;
  return money2(D(points).mul(D(rate)));
}

export interface RedemptionCapInput {
  /** The customer's current balance. */
  balance: number;
  /** Subtotal after the coupon/manual discount (the bill the cap is on). */
  discountedSubtotal: number;
  /** Currency per point. */
  rate: number;
  /** Cap as a % of the discounted subtotal (1–100). */
  maxPctOfBill: number;
}

export interface RedemptionCap {
  /** Most points that may be redeemed on this bill (≤ balance). */
  maxPoints: number;
  /** Their value. */
  maxValue: number;
  /** The cap in money: `maxPctOfBill`% of the discounted subtotal. */
  capValue: number;
}

/**
 * The most points a bill takes: min(balance, ⌊cap value / rate⌋), where the
 * cap value is `maxPctOfBill`% of the discounted subtotal (D6). 50 % of ₹60 at
 * ₹0.10 a point → ₹30 → 300 points.
 */
export function redemptionCap(input: RedemptionCapInput): RedemptionCap {
  const pct = Math.min(100, Math.max(0, Number(input.maxPctOfBill) || 0));
  const base = Math.max(0, Number(input.discountedSubtotal) || 0);
  const capValue = money2(D(base).mul(pct).div(100));
  if (!(input.rate > 0) || capValue <= 0) {
    return { maxPoints: 0, maxValue: 0, capValue };
  }
  const byCap = D(capValue)
    .div(D(input.rate))
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN)
    .toNumber();
  const maxPoints = Math.max(0, Math.min(Math.floor(input.balance), byCap));
  return {
    maxPoints,
    maxValue: redemptionValue(maxPoints, input.rate),
    capValue,
  };
}

export type RedemptionRefusal =
  | { code: 'LOYALTY_BELOW_MINIMUM_REDEMPTION'; minimum: number }
  | { code: 'LOYALTY_INSUFFICIENT_POINTS'; available: number }
  | {
      code: 'LOYALTY_REDEMPTION_CAP';
      maxPoints: number;
      maxValue: number;
      maxPctOfBill: number;
    };

/**
 * Why `points` can't be redeemed on this bill, or null when they can. The
 * balance check here is advisory; the conditional decrement under the order
 * lock is the rule.
 */
export function checkRedemption(
  points: number,
  input: RedemptionCapInput & { minimumRedemption: number },
): RedemptionRefusal | null {
  if (points < Math.max(1, input.minimumRedemption || 0)) {
    return {
      code: 'LOYALTY_BELOW_MINIMUM_REDEMPTION',
      minimum: Math.max(1, input.minimumRedemption || 0),
    };
  }
  if (points > input.balance) {
    return { code: 'LOYALTY_INSUFFICIENT_POINTS', available: input.balance };
  }
  const cap = redemptionCap(input);
  if (points > cap.maxPoints) {
    return {
      code: 'LOYALTY_REDEMPTION_CAP',
      maxPoints: cap.maxPoints,
      maxValue: cap.maxValue,
      maxPctOfBill: input.maxPctOfBill,
    };
  }
  return null;
}

/**
 * The earn base (D6, V-06): subtotal − coupon/manual discount − points
 * redeemed, pre-tax, without service charge, delivery or tip. Never < 0.
 */
export function earnBase(pricing: {
  subtotal?: unknown;
  discountAmount?: unknown;
  loyaltyRedemption?: { value?: unknown } | null;
}): number {
  const base = D(Number(pricing.subtotal) || 0)
    .minus(Number(pricing.discountAmount) || 0)
    .minus(Number(pricing.loyaltyRedemption?.value) || 0);
  return base.isNegative() ? 0 : money2(base);
}

/**
 * Points for an amount: ⌊amount × pointsPerUnit × multiplier⌋, exact (the
 * amount is taken to the paisa and multiplied as decimals, so ₹19.99 at 1/₹
 * is 19, never 18 from float noise).
 */
export function computeEarnPoints(
  amount: number,
  pointsPerUnit: number,
  multiplier: Prisma.Decimal.Value = 1,
): number {
  const a = D(amount).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (a.lte(0)) return 0;
  const exact = a.mul(D(pointsPerUnit)).mul(D(multiplier));
  return Math.max(
    0,
    exact.toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN).toNumber(),
  );
}

/**
 * Share of a bill refunded, capped at 1 (FIX-LOG 2026-10-05, D6): refunded ÷
 * the tax-inclusive total the customer was charged.
 */
export function refundFraction(refunded: number, total: number): number {
  if (!(refunded > 0) || !(total > 0)) return 0;
  return Math.min(1, D(refunded).div(D(total)).toNumber());
}

/**
 * The share of the **food** refunded, for loyalty (QA-8 P3-1). Points are
 * earned on the food (subtotal − discounts − points, {@link earnBase}), never
 * on the delivery fee, and redeemed points paid for food, so a refund
 * settles the delivery fee (and its GST) first and only what's left counts
 * against the food: a ₹40 fee-only refund reverses no points and gives no
 * redeemed points back, a full refund still counts as share 1.
 *
 * A refund row doesn't say what it was for, so this is a reading, and it
 * cuts both ways on a partial food refund of a delivery order (₹300 of a
 * ₹640 bill with a ₹40 fee is 260/600, not 300/640): fewer earned points
 * are reversed and fewer redeemed points come back. It never takes back
 * points on food the guest kept.
 *
 * When money paid only the fee (points paid all the food: `total ≤ fee`)
 * a refund is the fee's, so the share is 0: undoing the whole order (and
 * its redeemed points) is the cancel path's job, not a refund's.
 *
 * `total` is the tax-inclusive bill; `fee` the delivery fee plus its GST
 * (0 without one: the plain {@link refundFraction}). Service charge is not
 * split out (rare to refund alone).
 */
export function loyaltyRefundFraction(
  refunded: number,
  total: number,
  fee: number,
): number {
  const f = Number.isFinite(fee) && fee > 0 ? fee : 0;
  if (f === 0) return refundFraction(refunded, total);
  if (!(total > f)) return 0;
  return refundFraction(
    D(refunded).minus(f).toNumber(),
    D(total).minus(f).toNumber(),
  );
}

/** The delivery fee and its GST on an order's pricing (0 without one). */
export function deliveryFeeShare(pricing: {
  deliveryFee?: unknown;
  deliveryFeeTax?: unknown;
}): number {
  const fee = Number(pricing.deliveryFee) || 0;
  const tax = Number(pricing.deliveryFeeTax) || 0;
  return fee > 0 ? money2(D(fee).plus(tax > 0 ? tax : 0)) : 0;
}

/** Points to have given back after a refund of `fraction`: floored. */
export function releasedPointsFor(points: number, fraction: number): number {
  if (!(points > 0) || !(fraction > 0)) return 0;
  if (fraction >= 1) return points;
  return Math.min(
    points,
    D(points)
      .mul(D(fraction))
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN)
      .toNumber(),
  );
}

export interface PromotionLike {
  id: string;
  name: string;
  type: string;
  bonusPoints: number | null;
  multiplier: Prisma.Decimal.Value | null;
  conditions?: unknown;
}

export interface AppliedPromotion {
  id: string;
  name: string;
  /** Points on top of the base (tier) earn. */
  extra: number;
}

/**
 * The single best promotion for an earn (D13, no stacking): each candidate
 * is scored by the extra points it adds over `basePoints` (a multiplier
 * promotion multiplies the base earn; a bonus adds a flat amount), and only
 * those whose `conditions.minOrderAmount` the earn base meets count. The
 * caller has already filtered by window and `active`.
 */
export function bestPromotion(
  promotions: readonly PromotionLike[],
  basePoints: number,
  base: number,
): AppliedPromotion | null {
  let best: AppliedPromotion | null = null;
  for (const p of promotions) {
    const min = Number(
      (p.conditions as { minOrderAmount?: unknown } | null)?.minOrderAmount ??
        0,
    );
    if (Number.isFinite(min) && min > 0 && base < min) continue;
    let extra = 0;
    if (p.type === 'bonus_points') {
      extra = Math.max(0, Math.floor(Number(p.bonusPoints) || 0));
    } else if (p.type === 'multiplier' && p.multiplier != null) {
      const m = D(p.multiplier);
      if (m.gt(1)) {
        extra = D(basePoints)
          .mul(m.minus(1))
          .toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN)
          .toNumber();
      }
    }
    if (extra > 0 && (!best || extra > best.extra)) {
      best = { id: p.id, name: p.name, extra };
    }
  }
  return best;
}

/** Tier order rule (LOYALTY_TIER_ORDER): first at 0, strictly increasing. */
export function tiersAreOrdered(
  tiers: ReadonlyArray<{ name: string; minPoints: number; multiplier: number }>,
): boolean {
  if (tiers.length === 0) return false;
  const sorted = [...tiers].sort((a, b) => a.minPoints - b.minPoints);
  if (sorted[0].minPoints !== 0) return false;
  const names = new Set<string>();
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    const name = t.name.trim().toLowerCase();
    if (!name || names.has(name)) return false;
    names.add(name);
    if (!(t.multiplier >= 0.01 && t.multiplier <= 10)) return false;
    if (i > 0 && !(t.minPoints > sorted[i - 1].minPoints)) return false;
  }
  return true;
}

/** The highest tier `lifetimePoints` qualifies for; never below `current`. */
export function tierFor<T extends { id: string; minPoints: number }>(
  tiers: readonly T[],
  lifetimePoints: number,
  currentTierId: string | null,
): T | null {
  const sorted = [...tiers].sort((a, b) => b.minPoints - a.minPoints);
  const qualified = sorted.find((t) => lifetimePoints >= t.minPoints) ?? null;
  const current = currentTierId
    ? (sorted.find((t) => t.id === currentTierId) ?? null)
    : null;
  if (current && (!qualified || current.minPoints >= qualified.minPoints)) {
    return current;
  }
  return qualified;
}
