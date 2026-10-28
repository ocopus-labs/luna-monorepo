// CH-9: OrderService.writeRepricedOrder, its statements unchanged:
// promotions (cancel: give everything back; else settle what dropped) →
// the one write with the re-derived payment state → sales commissions →
// the refund-due audit row → the order read back with its table.
import { recomputeOrderPaymentState } from 'src/lib/payments';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type { RepricedOrderData } from '../interfaces/order-call-options.interface';
import type {
  OrderPricingDeps,
  RepricedWriteRequest,
  RepricedWriteResult,
} from '../interfaces/order-pricing.interface';
import { settleRepricedPromotionsTx } from './reprice-settle';

type WriteDeps = Pick<
  OrderPricingDeps,
  'releaseOrderPromotionsTx' | 'syncSalesCommissionsTx' | 'logger' | 'loyalty'
>;
type PaymentState = RepricedWriteResult['state'];

/** Coupon and points follow the re-price, in this transaction. */
async function settlePromotions(
  req: RepricedWriteRequest,
  data: RepricedOrderData,
  promotionsSettled: boolean | undefined,
  deps: WriteDeps,
): Promise<void> {
  const { tx, order, staffId } = req;
  if (data.status === 'cancelled') {
    // A cancelled order gives everything back.
    await deps.releaseOrderPromotionsTx(
      tx,
      order.businessId,
      order.id,
      staffId,
      'order_cancelled',
    );
    return;
  }
  if (!promotionsSettled) {
    await settleRepricedPromotionsTx({ tx, order, staffId, data }, deps);
  }
}

/** The columns written with the payment state (and the refund-due entry). */
function repricedColumns(
  req: RepricedWriteRequest,
  data: RepricedOrderData,
  st: PaymentState,
) {
  if (st.excess > 0) {
    data.auditTrail.push({
      action: 'order.refund_required',
      performedBy: 'system',
      performedAt: new Date().toISOString(),
      details: {
        refundDue: st.excess,
        total: st.total,
        netPaid: st.netPaid,
        triggeredBy: req.staffId,
      },
    });
  }
  return {
    pricing: data.pricing as unknown as object,
    auditTrail: data.auditTrail as unknown as object[],
    ...(data.items && { items: data.items as unknown as object[] }),
    ...(data.discountsApplied && {
      discountsApplied: data.discountsApplied as unknown as object[],
    }),
    ...(data.status && { status: data.status }),
    ...(data.timestamps && {
      timestamps: data.timestamps as unknown as object,
    }),
  };
}

/** The new total is below what is held: flagged, never clamped away. */
async function recordRefundDue(
  req: RepricedWriteRequest,
  state: PaymentState,
  deps: WriteDeps,
): Promise<void> {
  const { tx, order, staffId } = req;
  deps.logger.warn(
    `REFUND DUE: order ${order.orderNumber} total ${state.total} is below the ${state.netPaid} held; ${state.excess} must be refunded`,
  );
  await tx.auditLog.create({
    data: {
      businessId: order.businessId,
      userId: staffId,
      action: 'order.refund_required',
      resource: 'order',
      resourceId: order.id,
      details: {
        orderNumber: order.orderNumber,
        refundDue: state.excess,
        total: state.total,
        netPaid: state.netPaid,
      },
    },
  });
}

/**
 * Write an order's new items/pricing (plus whatever else `write` carries)
 * together with the balance and payment status re-derived from its
 * payments — one write, under the lock the caller holds. When the new total
 * is below what is held, the excess is flagged (audit trail + audit log +
 * response `refundDue`) rather than clamped away.
 */
export async function writeRepricedOrder(
  req: RepricedWriteRequest,
  deps: WriteDeps,
): Promise<RepricedWriteResult> {
  const { tx, order } = req;
  const { promotionsSettled, ...data } = req.write;
  await settlePromotions(req, data, promotionsSettled, deps);
  const state = await recomputeOrderPaymentState(
    tx,
    { id: order.id, businessId: order.businessId, pricing: data.pricing },
    (st) => repricedColumns(req, data, st),
  );
  // RX-20: the salesperson's commission follows the re-priced lines.
  await deps.syncSalesCommissionsTx(tx, order, data);
  if (state.excess > 0) await recordRefundDue(req, state, deps);
  const updated = await tx.order.findFirst({
    where: { id: order.id, businessId: order.businessId },
    include: ORDER_TABLE_INCLUDE,
  });
  return { order: updated, state };
}
