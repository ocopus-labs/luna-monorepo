// CH-9: the guards the coupon and points routes share
// (OrderService.assertPromotionsEditable, hasCouponLine), unchanged.
import { ConflictException } from '@nestjs/common';
import type { OrderDiscount, OrderPricing } from '../interfaces';

/** The order fields the coupon and points guard reads. */
export interface PromotionsEditableOrder {
  status: string;
  paymentStatus: string;
  updatedAt: Date;
  pricing: unknown;
}

export type PromotionsLockCode =
  'LOYALTY_REDEMPTION_LOCKED' | 'COUPON_NOT_APPLICABLE';

const OPEN_FOR_PROMOTIONS = ['active', 'preparing', 'ready', 'serving'];

/** The 409 for a paid or closed order, by route (literal codes: ERROR_CODES). */
const LOCKED: Record<PromotionsLockCode, () => ConflictException> = {
  LOYALTY_REDEMPTION_LOCKED: () =>
    new ConflictException({
      code: 'LOYALTY_REDEMPTION_LOCKED',
      message: 'This order is paid or closed, so its points can’t change.',
    }),
  COUPON_NOT_APPLICABLE: () =>
    new ConflictException({
      code: 'COUPON_NOT_APPLICABLE',
      message: 'This order is paid or closed, so its coupon can’t change.',
    }),
};

function locked(code: PromotionsLockCode): ConflictException {
  return LOCKED[code]();
}

function changedSince(order: PromotionsEditableOrder, expected?: string) {
  if (!expected) return false;
  return new Date(expected).getTime() !== order.updatedAt.getTime();
}

function unpaidAndOpen(order: PromotionsEditableOrder): boolean {
  if (!OPEN_FOR_PROMOTIONS.includes(order.status)) return false;
  return order.paymentStatus === 'pending';
}

/**
 * Coupon and points can change only while nothing has been paid: a stale
 * screen is a 409 `ORDER_CHANGED`; a paid or closed order, or one priced
 * before per-line tax (no coupon or points re-pricing for it), is `code`.
 */
export function assertPromotionsEditable(
  order: PromotionsEditableOrder,
  expectedUpdatedAt: string | undefined,
  code: PromotionsLockCode,
): void {
  if (changedSince(order, expectedUpdatedAt)) {
    throw new ConflictException({
      code: 'ORDER_CHANGED',
      message: 'This order changed on another screen. Refresh and try again.',
    });
  }
  if (!unpaidAndOpen(order)) throw locked(code);
  if (!(order.pricing as OrderPricing | null)?.taxContext) throw locked(code);
}

/** The order carries a coupon line (online orders store no terms). */
export function hasCouponLine(order: { discountsApplied?: unknown }): boolean {
  const lines = (order.discountsApplied ?? []) as OrderDiscount[];
  return Array.isArray(lines) && lines.some((d) => Boolean(d?.couponId));
}
