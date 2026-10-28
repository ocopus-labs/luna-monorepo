// CH-7: the two bills of a split: what stays on the source, what the new
// order carries, and the payments the source already holds.
import { BadRequestException } from '@nestjs/common';
import {
  MONEY_EPSILON,
  deriveOrderPaymentState,
  loadOrderPayments,
} from 'src/lib/payments';
import type { OrderItem, OrderPricing } from '../interfaces';
import type {
  LockedOrder,
  OrderTableOpsDeps,
  Tx,
} from '../interfaces/order-table-ops.interface';

type Reprice = Pick<OrderTableOpsDeps, 'repriceFrom'>;

export const liveLines = (items: OrderItem[]) =>
  items.filter((i) => i.status !== 'cancelled');

/**
 * What was already paid stays on the source order (payments can't be
 * split). It must still be covered by the items that remain, or the
 * customer would be charged twice for the moved ones (ORD-10). Answers the
 * gross paid.
 */
export async function assertPaidStillCovered(
  tx: Tx,
  source: LockedOrder,
  sourcePricing: OrderPricing,
): Promise<number> {
  const paid = deriveOrderPaymentState(
    sourcePricing.total,
    await loadOrderPayments(tx, source),
  );
  if (paid.grossPaid > sourcePricing.total + MONEY_EPSILON) {
    throw new BadRequestException(
      `${paid.grossPaid} has already been paid on this order, more than the ${sourcePricing.total} the remaining items would cost. Move fewer items.`,
    );
  }
  return paid.grossPaid;
}

/**
 * The new order keeps a manual percentage discount and the business's
 * service-charge rate. A fixed discount, a coupon and redeemed points stay
 * on the source only (BE-CUS-04): the leftover `discountAmount` must not be
 * re-read as a fixed discount here, or both halves would get it.
 */
export function splitOffPricing(
  existing: OrderPricing,
  itemsToMove: OrderItem[],
  deps: Reprice,
): OrderPricing {
  const keepPct = existing.discountType === 'percentage' && !existing.coupon;
  return deps.repriceFrom(
    {
      ...existing,
      coupon: undefined,
      loyaltyRedemption: undefined,
      ...(!keepPct && {
        discountType: undefined,
        discountValue: undefined,
        discountAmount: 0,
      }),
      // A legacy flat service charge stays on the source order.
      ...(existing.serviceChargeRate == null && {
        serviceCharge: 0,
      }),
      // So does the delivery fee: one delivery, on the source order.
      deliveryFee: undefined,
    },
    liveLines(itemsToMove),
  );
}
