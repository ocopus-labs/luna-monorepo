import { Prisma } from '@prisma/client';
import { money2 } from './redemption';

/**
 * A coupon's terms as priced onto an order (`pricing.coupon`, BE-CUS-28).
 * Every re-price recomputes the discount from these, so a percentage coupon
 * stays a percentage after items change and the minimum is re-checked.
 */
export interface OrderCouponTerms {
  couponId: string;
  code: string;
  /** flat | percent | free_delivery */
  type: string;
  value: number;
  maxDiscount: number | null;
  minOrderValue: number;
}

export function couponTermsOf(coupon: {
  id: string;
  code: string;
  discountType: string;
  discountValue: Prisma.Decimal.Value;
  maxDiscount: Prisma.Decimal.Value | null;
  minOrderValue: Prisma.Decimal.Value;
}): OrderCouponTerms {
  return {
    couponId: coupon.id,
    code: coupon.code,
    type: coupon.discountType,
    value: money2(coupon.discountValue),
    maxDiscount: coupon.maxDiscount == null ? null : money2(coupon.maxDiscount),
    minOrderValue: money2(coupon.minOrderValue),
  };
}

/**
 * The discount a coupon gives on `subtotal`, to the paisa, never above the
 * subtotal. Free delivery is applied to the delivery fee by the caller.
 */
export function couponDiscount(
  terms: Pick<OrderCouponTerms, 'type' | 'value' | 'maxDiscount'>,
  subtotal: number,
): { discountAmount: number; freeDelivery: boolean } {
  if (terms.type === 'free_delivery') {
    return { discountAmount: 0, freeDelivery: true };
  }
  const base = new Prisma.Decimal(Math.max(0, Number(subtotal) || 0));
  let d = new Prisma.Decimal(0);
  if (terms.type === 'flat') {
    d = new Prisma.Decimal(terms.value);
  } else if (terms.type === 'percent') {
    d = base.mul(terms.value).div(100);
    if (terms.maxDiscount != null) {
      d = Prisma.Decimal.min(d, new Prisma.Decimal(terms.maxDiscount));
    }
  }
  d = Prisma.Decimal.max(0, Prisma.Decimal.min(d, base));
  return { discountAmount: money2(d), freeDelivery: false };
}

/** Whether `subtotal` meets the coupon's minimum (exact to the paisa). */
export function meetsCouponMinimum(
  terms: Pick<OrderCouponTerms, 'minOrderValue'>,
  subtotal: number,
): boolean {
  return money2(subtotal) + 1e-9 >= money2(terms.minOrderValue || 0);
}
