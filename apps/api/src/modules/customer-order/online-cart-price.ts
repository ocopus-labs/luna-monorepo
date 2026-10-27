import type { Logger } from '@nestjs/common';
import { freeDeliveryApplies } from '@ocopus/domain';
import type { GuestDeliveryCharge } from 'src/lib/packs/guest-delivery.port';
import type { CouponResult } from 'src/modules/coupon';
import type { OrderItem, OrderPricing } from 'src/modules/order';
import { priceOrder, toPricingLines, type TaxService } from 'src/modules/tax';
import {
  applyCartTax,
  cartServiceCharge,
  type CartMenuItem,
} from './customer-cart-pricing';

/** What one online pricing pass needs: the resolved cart and its extras. */
export interface OnlineCartPricingInput {
  restaurant: { id: string; settings: unknown };
  orderItems: OrderItem[];
  menuItemMap: Map<string, CartMenuItem>;
  /** The zone/band fee for the pin; null for takeaway. */
  delivery: GuestDeliveryCharge | null;
  couponResult: CouponResult | null;
  /** CX5 "free delivery above ₹X" (the owner's delivery rules). */
  freeAbove?: number | null;
}

export interface OnlineCartPrice {
  pricing: OrderPricing;
  deliveryFeeWaived: boolean;
  freeDeliveryApplied: boolean;
}

export interface OnlineCartPricingDeps {
  taxService: Pick<TaxService, 'getSettings'>;
  logger: Logger;
}

const roundMoney = (n: number) => Math.round(n * 100) / 100;

/** The delivery fee a cart pays, and why it pays none. */
function deliveryFeeOutcome(input: OnlineCartPricingInput): {
  fee: number;
  waived: boolean;
  freeAboveApplied: boolean;
} {
  const { delivery, couponResult } = input;
  // A free-delivery coupon waives the zone fee; the fee is a pricing line
  // computed here, never settled out of band (BE-24).
  const waived = couponResult?.freeDelivery === true;
  const freeAboveApplied =
    !!delivery && delivery.fee > 0 && !waived && freeAboveReached(input);
  const fee = delivery && !waived && !freeAboveApplied ? delivery.fee : 0;
  return { fee, waived, freeAboveApplied };
}

/** CX5: "free delivery above ₹X", on the items after the coupon. */
function freeAboveReached(input: OnlineCartPricingInput): boolean {
  const itemsAfterCoupon =
    input.orderItems.reduce((sum, item) => sum + item.totalPrice, 0) -
    (input.couponResult?.discountAmount ?? 0);
  return freeDeliveryApplies(
    input.freeAbove ?? null,
    roundMoney(itemsAfterCoupon),
  );
}

/** The coupon's amount as a fixed order discount, when it has one. */
function couponDiscount(couponResult: CouponResult | null) {
  return couponResult?.discountAmount
    ? {
        discount: {
          type: 'fixed' as const,
          value: couponResult.discountAmount,
        },
      }
    : {};
}

/**
 * Tax and one pricing pass over resolved lines: discount, then tax on the
 * discounted value, then the delivery fee (shared with POS,
 * tax/utils/order-pricing.ts). The quote and the checkout both price here,
 * so what the customer is shown is what they are charged (BE-02, G2).
 */
export async function priceOnlineCart(
  deps: OnlineCartPricingDeps,
  input: OnlineCartPricingInput,
): Promise<OnlineCartPrice> {
  const { restaurant, orderItems, delivery, couponResult } = input;
  const taxContext = await applyCartTax(
    deps,
    restaurant,
    orderItems,
    input.menuItemMap,
  );
  const { fee, waived, freeAboveApplied } = deliveryFeeOutcome(input);
  const pricing: OrderPricing = priceOrder({
    lines: toPricingLines(orderItems),
    ...couponDiscount(couponResult),
    ...(fee > 0 && { deliveryFee: fee }),
    // CX5 (plan §4.13): the business's own delivery is part of a composite
    // supply; its fee is taxed at the principal (restaurant) rate.
    ...(delivery && { deliveryFeeTaxed: true }),
    // QA P0-4: online takeaway / delivery never carries the service
    // charge; the rule lives in `priceOrder` (dine-in only).
    ...cartServiceCharge(restaurant.settings, 'online'),
    tax: taxContext,
  });
  // The coupon's terms ride on the order, so a staff edit re-prices the
  // coupon instead of keeping a stale amount (BE-CUS-28).
  if (couponResult) pricing.coupon = couponResult.terms;
  return {
    pricing,
    deliveryFeeWaived: waived,
    freeDeliveryApplied: freeAboveApplied,
  };
}
