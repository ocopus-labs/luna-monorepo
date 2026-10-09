import type { Prisma } from '@prisma/client';
import type { CouponReleaseReason } from '@ocopus/domain';

// Transaction helpers with no module imports, so the order and payment
// services (and their specs) can use them without loading the coupon module.
/**
 * Give an order's coupon use back, inside the caller's transaction (see
 * `CouponService.releaseForOrderTx`). The row is kept with `released_at` and a
 * reason; the counter moves only for a row this call released, so a replay
 * releases once. Runs whether or not the `coupons` feature is on now (D17).
 */
export async function releaseCouponsForOrderTx(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  orderId: string,
  reason: CouponReleaseReason,
): Promise<number> {
  const rows = await tx.couponRedemption.findMany({
    where: { restaurantId, orderId, releasedAt: null },
    select: { id: true, couponId: true },
  });
  let released = 0;
  for (const row of rows) {
    const done = await tx.couponRedemption.updateMany({
      where: { id: row.id, restaurantId, releasedAt: null },
      data: { releasedAt: new Date(), releaseReason: reason },
    });
    if (done.count === 0) continue;
    await tx.coupon.updateMany({
      where: { id: row.couponId, restaurantId, redemptionCount: { gt: 0 } },
      data: { redemptionCount: { decrement: 1 } },
    });
    released++;
  }
  return released;
}

/** Keep the live redemption's amount in step with a re-priced order. */
export async function syncCouponRedemptionAmountTx(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  orderId: string,
  discountAmount: number,
): Promise<void> {
  await tx.couponRedemption.updateMany({
    where: { restaurantId, orderId, releasedAt: null },
    data: { discountAmount },
  });
}
