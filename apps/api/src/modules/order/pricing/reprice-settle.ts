// CH-9: OrderService.settleRepricedPromotionsTx, its statements unchanged:
// read the order's pricing before the write → the coupon dropped (release)
// or re-amounted (sync) → the points dropped (release).
import {
  releaseCouponsForOrderTx,
  syncCouponRedemptionAmountTx,
} from 'src/modules/coupon';
import type { OrderDiscount, OrderPricing } from '../interfaces';
import type {
  OrderPricingDeps,
  RepricedPromotionsSettle,
} from '../interfaces/order-pricing.interface';

/** What the order held before this re-price. */
interface SettleBefore {
  prev: OrderPricing;
  /** The receipt's discount lines (`discountsApplied`). */
  lines: OrderDiscount[];
  now: string;
}

async function readBefore(s: RepricedPromotionsSettle): Promise<SettleBefore> {
  const before = await s.tx.order.findFirst({
    where: { id: s.order.id, businessId: s.order.businessId },
    select: { pricing: true, discountsApplied: true },
  });
  const prev = (before?.pricing ?? {}) as unknown as OrderPricing;
  const now = new Date().toISOString();
  // The receipt prints `discountsApplied`: its coupon line follows the
  // coupon (dropped with it, or re-amounted on a re-price).
  const lines =
    s.data.discountsApplied ??
    (before?.discountsApplied as unknown as OrderDiscount[] | undefined) ??
    [];
  return { prev, lines, now };
}

async function dropCoupon(
  s: RepricedPromotionsSettle,
  b: SettleBefore,
): Promise<void> {
  const { tx, order, data } = s;
  data.discountsApplied = b.lines.filter((d) => !d.couponId);
  await releaseCouponsForOrderTx(tx, order.businessId, order.id, 'removed');
  data.auditTrail.push({
    action: 'order.coupon_dropped',
    performedBy: 'system',
    performedAt: b.now,
    details: {
      code: b.prev.coupon.code,
      reason: 'COUPON_MIN_ORDER_NOT_MET',
      minOrderValue: b.prev.coupon.minOrderValue,
      triggeredBy: s.staffId,
    },
  });
}

async function reamountCoupon(
  s: RepricedPromotionsSettle,
  b: SettleBefore,
): Promise<void> {
  const { tx, order, data } = s;
  const amount = data.pricing.discountAmount;
  await syncCouponRedemptionAmountTx(tx, order.businessId, order.id, amount);
  data.discountsApplied = b.lines.map((d) =>
    d.couponId ? { ...d, value: amount, amount } : d,
  );
}

function couponReamounted(s: RepricedPromotionsSettle, b: SettleBefore) {
  const amount = s.data.pricing.discountAmount;
  return Number(b.prev.discountAmount) !== Number(amount);
}

async function settleCoupon(
  s: RepricedPromotionsSettle,
  b: SettleBefore,
): Promise<void> {
  const kept = s.data.pricing.coupon;
  if (!kept && b.prev.coupon) return dropCoupon(s, b);
  if (kept && couponReamounted(s, b)) return reamountCoupon(s, b);
}

async function dropPoints(
  s: RepricedPromotionsSettle,
  b: SettleBefore,
  deps: Pick<OrderPricingDeps, 'loyalty'>,
): Promise<void> {
  const redemption = b.prev.loyaltyRedemption;
  await deps.loyalty.releaseRedemptionTx(s.tx, {
    businessId: s.order.businessId,
    orderId: s.order.id,
    redemption,
    reason: 'bill changed, points over the cap',
    userId: s.staffId === 'system' ? null : s.staffId,
  });
  s.data.auditTrail.push({
    action: 'order.points_dropped',
    performedBy: 'system',
    performedAt: b.now,
    details: {
      points: redemption.points,
      reason: 'LOYALTY_REDEMPTION_CAP',
      triggeredBy: s.staffId,
    },
  });
}

/**
 * After a re-price (items added/removed, discount, split, merge): a coupon
 * that fell below its minimum, or points that no longer fit the cap, came
 * off the pricing; give their use back now, in the order's transaction
 * (BE-CUS-28, D6). A coupon that stayed has its recorded amount updated.
 */
export async function settleRepricedPromotionsTx(
  s: RepricedPromotionsSettle,
  deps: Pick<OrderPricingDeps, 'loyalty'>,
): Promise<void> {
  const before = await readBefore(s);
  await settleCoupon(s, before);
  const dropped =
    before.prev.loyaltyRedemption && !s.data.pricing.loyaltyRedemption;
  if (dropped) await dropPoints(s, before, deps);
}
