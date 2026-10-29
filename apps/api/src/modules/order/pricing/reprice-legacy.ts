// CH-9: OrderService.repriceLegacy. CH-FX2: the coupon and the points on
// the order stay (they were dropped, and the coupon's use released while its
// discount still applied).
import type { PricingDiscount } from '@ocopus/domain';
import {
  redemptionCap,
  redemptionValue,
  type OrderCouponTerms,
} from 'src/lib/loyalty';
import { roundMoney } from 'src/lib/payments';
import type { OrderLoyaltyRedemption } from 'src/modules/loyalty';
import type { OrderItem, OrderPricing } from '../interfaces';

/** What `repriceOrder` worked out for the order: its coupon and discount. */
export interface LegacyRepriceTerms {
  coupon?: OrderCouponTerms;
  discount?: PricingDiscount;
}

/** The points still on the bill, and what they take off. */
interface LegacyPoints {
  redemption?: OrderLoyaltyRedemption;
  pointsDiscount: number;
}

function legacyDiscountAmount(
  discount: PricingDiscount | undefined,
  subtotal: number,
): number {
  if (!discount) return 0;
  const value = Math.max(0, Number(discount.value) || 0);
  const amount =
    discount.type === 'percentage'
      ? (subtotal * Math.min(100, value)) / 100
      : value;
  return roundMoney(Math.min(amount, subtotal));
}

function legacyServiceCharge(existing: OrderPricing, subtotal: number): number {
  return existing.serviceChargeRate != null
    ? roundMoney((subtotal * existing.serviceChargeRate) / 100)
    : roundMoney(Math.max(0, Number(existing.serviceCharge) || 0));
}

/**
 * CH-FX2: points stay while they fit the cap on the bill after the
 * discount (as on a per-line-taxed order, D6); otherwise they drop off and
 * the caller gives them back. They come off after the discount, never
 * below zero.
 */
function legacyPoints(
  existing: OrderPricing,
  discounted: number,
): LegacyPoints {
  const redemption = existing.loyaltyRedemption;
  if (!redemption) return { pointsDiscount: 0 };
  const cap = redemptionCap({
    balance: redemption.points,
    discountedSubtotal: discounted,
    rate: redemption.rate,
    maxPctOfBill: redemption.maxPctOfBill,
  });
  if (redemption.points > cap.maxPoints) return { pointsDiscount: 0 };
  const value = redemptionValue(redemption.points, redemption.rate);
  const pointsDiscount = roundMoney(Math.min(value, Math.max(0, discounted)));
  return {
    redemption: { ...redemption, value: pointsDiscount },
    pointsDiscount,
  };
}

/** A stored GST split is kept, scaled to the new tax amount. */
function scaledTaxBreakdown(
  existing: OrderPricing,
  taxAmount: number,
): OrderPricing['taxBreakdown'] {
  const taxBreakdown = existing.taxBreakdown;
  if (!taxBreakdown) return taxBreakdown;
  const oldTax = Number(existing.taxAmount) || 0;
  const factor = oldTax > 0 ? taxAmount / oldTax : 0;
  return {
    ...taxBreakdown,
    componentTotals: Object.fromEntries(
      Object.entries(taxBreakdown.componentTotals ?? {}).map(([k, v]) => [
        k,
        roundMoney(Number(v) * factor),
      ]),
    ),
    totalTax: taxAmount,
  };
}

/** The coupon and points kept on the re-priced legacy bill. */
function keptPromotions(
  coupon: OrderCouponTerms | undefined,
  points: LegacyPoints,
): Partial<OrderPricing> {
  return {
    ...(coupon && { coupon }),
    ...(points.redemption && {
      loyaltyRedemption: points.redemption,
      pointsDiscount: points.pointsDiscount,
    }),
  };
}

/**
 * Orders priced before the GST pricing change keep the formula they were
 * created with, so an open pre-deploy order never changes total silently:
 * tax = blended rate × subtotal (before discount), service charge untaxed,
 * total = subtotal + tax − discount − points + service charge. A stored GST
 * split is kept, scaled to the new tax amount. CH-FX2: the coupon (its
 * discount re-amounted from its terms by the caller) and the points within
 * the cap stay on the bill.
 */
export function repriceLegacy(
  existing: OrderPricing,
  items: OrderItem[],
  terms: LegacyRepriceTerms,
): OrderPricing {
  const { coupon, discount } = terms;
  const subtotal = roundMoney(items.reduce((s, i) => s + i.totalPrice, 0));
  const rate = Number(existing.taxRate) || 0;
  const taxAmount = roundMoney((subtotal * rate) / 100);
  const discountAmount = legacyDiscountAmount(discount, subtotal);
  const points = legacyPoints(existing, roundMoney(subtotal - discountAmount));
  const serviceCharge = legacyServiceCharge(existing, subtotal);
  const total = roundMoney(
    Math.max(
      0,
      subtotal +
        taxAmount -
        discountAmount -
        points.pointsDiscount +
        serviceCharge,
    ),
  );
  const taxBreakdown = scaledTaxBreakdown(existing, taxAmount);
  return {
    subtotal,
    taxRate: rate,
    taxAmount,
    ...(discount && {
      discountType: discount.type,
      discountValue: discount.value,
    }),
    discountAmount,
    serviceCharge,
    ...(existing.serviceChargeRate != null && {
      serviceChargeRate: existing.serviceChargeRate,
    }),
    total,
    ...(taxBreakdown && { taxBreakdown }),
    ...keptPromotions(coupon, points),
  };
}
