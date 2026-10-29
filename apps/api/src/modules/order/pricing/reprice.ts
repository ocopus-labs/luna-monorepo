// CH-9: OrderService.repriceFrom as named steps: the schemes stamped
// again → line discounts follow their lines → the coupon or stored discount
// → (legacy orders: the old formula) → points kept only within the cap →
// the shared engine. CH-FX2: a stored discount of 0 is no discount; legacy
// orders keep their coupon and points.
import {
  itemsWithPromotions,
  lineDiscountAmount,
  linePromotedAmount,
  netSubtotal,
  priceOrder,
  pricingPromotionRules,
  toPricingLines,
  type PricingDiscount,
  type PromotionRule,
} from '@ocopus/domain';
import {
  couponDiscount,
  meetsCouponMinimum,
  redemptionCap,
  redemptionValue,
  type OrderCouponTerms,
} from 'src/lib/loyalty';
import { roundMoney } from 'src/lib/payments';
import type { OrderLoyaltyRedemption } from 'src/modules/loyalty';
import type { OrderItem, OrderPricing } from '../interfaces';
import { repriceLegacy } from './reprice-legacy';

/** The coupon still on the bill and the discount it (or a manual one) gives. */
interface RepricedDiscount {
  coupon?: OrderCouponTerms;
  discount?: PricingDiscount;
}

type StampedLine = Pick<OrderItem, 'promotionId' | 'promotions'>;

function restampLine(item: OrderItem, stamped: StampedLine): void {
  delete item.promotionId;
  delete item.promotions;
  if (stamped.promotions) {
    item.promotionId = stamped.promotionId;
    item.promotions = stamped.promotions;
  }
}

/**
 * RX-21: the schemes the order was rung up under, applied again to the
 * lines as they are now (a void can break a set, a round complete one),
 * exactly as `priceOrder` will; written onto the lines in place. Without
 * rules, stale shares (a line merged in from an order that had a scheme)
 * are cleared, so nothing subtracts what the bill doesn't.
 */
function restampSchemes(items: OrderItem[], rules: PromotionRule[]): void {
  const stale = rules.length > 0 || items.some((i) => i.promotions);
  if (!stale) return;
  itemsWithPromotions(items, rules).forEach((stamped, i) =>
    restampLine(items[i], stamped),
  );
}

/**
 * RX-20: a line's stored discount amount follows its line (a quantity
 * change), as `priceOrder` works it out again from type and value (RX-21:
 * on what the schemes left of the line).
 */
function refreshLineDiscounts(items: OrderItem[]): void {
  for (const item of items) {
    if (!item.lineDiscount) continue;
    item.lineDiscount = {
      ...item.lineDiscount,
      amount: lineDiscountAmount(linePromotedAmount(item), item.lineDiscount),
    };
  }
}

/** Below its minimum a coupon drops off (the caller releases the use). */
function couponTerms(
  coupon: OrderCouponTerms,
  subtotal: number,
): RepricedDiscount {
  if (!meetsCouponMinimum(coupon, subtotal)) return {};
  const amount = couponDiscount(coupon, subtotal).discountAmount;
  if (amount > 0) return { coupon, discount: { type: 'fixed', value: amount } };
  return { coupon };
}

/**
 * CH-FX2: a stored type and value are the discount in force, and a value
 * of 0 is "no discount" (`applyDiscount` with 0 clears the previous one):
 * it never falls back to the old `discountAmount`.
 */
function storedDiscount(existing: OrderPricing): PricingDiscount | undefined {
  if (existing.discountType && existing.discountValue != null) {
    const value = Number(existing.discountValue) || 0;
    return value > 0 ? { type: existing.discountType, value } : undefined;
  }
  // Older online coupon orders store only the amount.
  if (Number(existing.discountAmount) > 0) {
    return { type: 'fixed', value: Number(existing.discountAmount) };
  }
  return undefined;
}

/**
 * A coupon is re-priced from its stored terms (BE-CUS-28): a percentage
 * stays a percentage, and below its minimum it drops off.
 */
function repricedDiscount(
  existing: OrderPricing,
  subtotal: number,
): RepricedDiscount {
  if (existing.coupon) return couponTerms(existing.coupon, subtotal);
  return { discount: storedDiscount(existing) };
}

function discountOff(
  discount: PricingDiscount | undefined,
  subtotal: number,
): number {
  if (!discount) return 0;
  if (discount.type === 'percentage') {
    return roundMoney((subtotal * Math.min(100, discount.value)) / 100);
  }
  return Math.min(subtotal, discount.value);
}

/**
 * Points stay only while they fit the cap on the re-priced bill (D6);
 * otherwise they drop off and the caller gives them back.
 */
function keptRedemption(
  existing: OrderPricing,
  subtotal: number,
  discount: PricingDiscount | undefined,
): OrderLoyaltyRedemption | undefined {
  const redemption = existing.loyaltyRedemption;
  if (!redemption) return redemption;
  const cap = redemptionCap({
    balance: redemption.points,
    discountedSubtotal: roundMoney(subtotal - discountOff(discount, subtotal)),
    rate: redemption.rate,
    maxPctOfBill: redemption.maxPctOfBill,
  });
  return redemption.points > cap.maxPoints ? undefined : redemption;
}

function serviceChargeTerms(existing: OrderPricing) {
  return existing.serviceChargeRate != null
    ? { serviceChargeRate: existing.serviceChargeRate }
    : { flatServiceCharge: Number(existing.serviceCharge) || 0 };
}

function deliveryTerms(existing: OrderPricing) {
  return {
    ...(Number(existing.deliveryFee) > 0 && {
      deliveryFee: Number(existing.deliveryFee),
    }),
    // CX5: a taxed delivery fee stays taxed on every re-price.
    ...(existing.deliveryFeeTaxed === true && { deliveryFeeTaxed: true }),
  };
}

/** The bill through the shared engine, with what stayed on it. */
function priceRepriced(
  existing: OrderPricing,
  items: OrderItem[],
  rules: PromotionRule[],
  terms: RepricedDiscount & { redemption?: OrderLoyaltyRedemption },
): OrderPricing {
  const { coupon, discount, redemption } = terms;
  const priced = priceOrder({
    lines: toPricingLines(items, 0),
    discount,
    ...(redemption && {
      pointsValue: redemptionValue(redemption.points, redemption.rate),
    }),
    ...serviceChargeTerms(existing),
    ...deliveryTerms(existing),
    ...(rules.length > 0 && { promotions: rules }),
    tax: existing.taxContext,
  });
  return {
    ...priced,
    ...(coupon && { coupon }),
    ...(redemption && {
      loyaltyRedemption: { ...redemption, value: priced.pointsDiscount ?? 0 },
    }),
  };
}

/**
 * Re-price `items` (non-cancelled) with the discount, service charge and
 * tax context already on the order, through the shared engine
 * (tax/utils/order-pricing.ts). Orders priced before per-line tax have no
 * `taxContext` and re-price with the formula they were created with.
 */
export function repriceOrder(
  existing: OrderPricing,
  items: OrderItem[],
): OrderPricing {
  const rules = pricingPromotionRules(existing);
  restampSchemes(items, rules);
  refreshLineDiscounts(items);
  // RX-20: the coupon, its minimum and the points cap are on the subtotal
  // after line discounts (Σ lines when there are none), as at creation.
  const subtotal = netSubtotal(items);
  const { coupon, discount } = repricedDiscount(existing, subtotal);
  if (!existing.taxContext) {
    // CH-FX2: a legacy order keeps its coupon and points (within the cap).
    return repriceLegacy(existing, items, { coupon, discount });
  }
  const redemption = keptRedemption(existing, subtotal, discount);
  return priceRepriced(existing, items, rules, {
    coupon,
    discount,
    redemption,
  });
}
