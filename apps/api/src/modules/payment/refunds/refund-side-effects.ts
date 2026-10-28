import { ServiceUnavailableException } from '@nestjs/common';
import type { Logger } from '@nestjs/common';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import { releaseCouponsForOrderTx } from 'src/lib/loyalty/coupon-release';
import type { PaymentLoyalty } from 'src/lib/loyalty/payment-loyalty';
import type { RestockRequest } from 'src/modules/inventory';
import type { RefundDeps, RefundPromotionsInput, Tx } from './refund.types';

/** One refund's (or return's) return to stock (BE-INV-19). */
export interface RefundRestockInput {
  businessId: string;
  orderId: string;
  orderNumber?: string | null;
  refundId: string;
  requests: readonly RestockRequest[];
  performedById: string;
  /** Money already went back: stock never vetoes recording it. */
  lenient?: boolean;
}

/**
 * Return to stock (BE-INV-19), inside the refund's transaction. Without
 * the inventory module wired (unit specs), a restock request is refused
 * rather than silently dropped.
 */
export async function postRestock(
  restock: RefundDeps['restock'],
  tx: Tx,
  input: RefundRestockInput,
): Promise<CatalogStockStateChange[]> {
  if (!input.requests.length) return [];
  const { businessId, ...request } = input;
  if (!restock) {
    // A completing gateway refund is recorded whatever happens to stock.
    if (input.lenient) return [];
    throw new ServiceUnavailableException(
      'Stock returns are not available right now. Nothing was refunded.',
    );
  }
  return restock.post(tx, businessId, request);
}

/** What loyalty settlement on a refund needs from the facade. */
export interface RefundPromotionsPorts {
  loyalty?: PaymentLoyalty;
  logger: Pick<Logger, 'error'>;
}

/** The order carries a coupon (POS terms, or an online coupon line). */
function orderHasCoupon(order: {
  pricing: unknown;
  discountsApplied?: unknown;
}): boolean {
  if ((order.pricing as { coupon?: unknown } | null)?.coupon) return true;
  const lines = (order.discountsApplied ?? []) as Array<{ couponId?: unknown }>;
  return Array.isArray(lines) && lines.some((d) => Boolean(d?.couponId));
}

/**
 * A lenient settle: the gateway already returned the money, so a loyalty
 * failure must not roll back recording it. Savepoint; the refund cron
 * settles it later.
 */
async function settleLoyaltyLeniently(
  ports: RefundPromotionsPorts & { loyalty: PaymentLoyalty },
  tx: Tx,
  input: RefundPromotionsInput,
): Promise<void> {
  const { businessId, order } = input;
  await tx.$executeRawUnsafe('SAVEPOINT refund_loyalty');
  try {
    await ports.loyalty.settleRefundsTx(tx, businessId, order.id);
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT refund_loyalty');
  } catch (err) {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT refund_loyalty');
    ports.logger.error(
      `Loyalty refund settlement deferred for order ${order.id}: ${(err as Error).name}`,
    );
    await tx.auditLog.create({
      data: {
        businessId,
        userId: null,
        action: 'loyalty.refund_settle_pending',
        resource: 'order',
        resourceId: order.id,
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma's Json input needs it
        details: { reason: 'settle_failed' } as object,
      },
    });
  }
}

/**
 * Loyalty and coupons on a settled refund, inside the refund's transaction
 * (BE-CUS-21): the earn is reversed and redeemed points given back pro
 * rata to the food refunded (the delivery fee is settled first: QA-8
 * P3-1, `loyaltyRefundFraction`), and a bill refunded in full gives
 * its coupon use back. Both are idempotent per refunded amount, and run
 * whether or not the features are on now (D17). The 10-minute cron stays
 * the backstop for gateway refunds that settle later.
 */
export async function settleRefundPromotionsTx(
  ports: RefundPromotionsPorts,
  tx: Tx,
  input: RefundPromotionsInput,
): Promise<void> {
  const { loyalty } = ports;
  if (loyalty && input.lenient) {
    await settleLoyaltyLeniently({ ...ports, loyalty }, tx, input);
  } else if (loyalty) {
    await loyalty.settleRefundsTx(tx, input.businessId, input.order.id);
  }
  if (input.orderPaymentStatus === 'refunded' && orderHasCoupon(input.order)) {
    await releaseCouponsForOrderTx(
      tx,
      input.businessId,
      input.order.id,
      'order_refunded',
    );
  }
}
