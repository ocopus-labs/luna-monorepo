// CH-8: what a void writes. A line among others: the re-priced bill and the
// order's status rollup. The last live line: the order itself is cancelled,
// by the same rules as a direct cancel (ORD-16: money held is refunded
// first; an armed gateway attempt blocks it), and the table pack's settle.
import { BadRequestException } from '@nestjs/common';
import type { TableStatus } from '@ocopus/domain';
import type {
  AfterCommitEffects,
  OrderSettleContext,
} from 'src/lib/orders/order-lifecycle';
import {
  MONEY_EPSILON,
  assertNoArmedGatewayAttempt,
  clearGatewayAttempts,
  deriveOrderPaymentState,
  loadOrderPayments,
  moneyText,
} from 'src/lib/payments';
import type { OrderTimestamps } from '../interfaces';
import type {
  CancelStep,
  CancelTxResult,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { stockScopeOf } from './item-common';
import { applyDerivedStatus } from './item-transitions';

/** ORD-16: the last line can't cancel an order with money still held. */
async function assertNothingHeld(tx: Tx, step: CancelStep): Promise<void> {
  const { existing } = step;
  const held = deriveOrderPaymentState(
    0,
    await loadOrderPayments(tx, existing),
  );
  if (held.netPaid > MONEY_EPSILON) {
    throw new BadRequestException({
      code: 'REFUND_REQUIRED',
      message: `This is the last item and the order has ${moneyText(held.netPaid, existing.currency)} paid on it. Refund the payment(s) before cancelling it.`,
    });
  }
  await assertNoArmedGatewayAttempt(
    tx,
    step.input.actor.businessId,
    step.input.orderId,
  );
}

/** The order's own cancel: its timestamp and its trail row. */
function stampOrderCancelled(step: CancelStep): OrderTimestamps {
  const timestamps = step.existing.timestamps as unknown as OrderTimestamps;
  timestamps.cancelledAt = step.now;
  step.auditTrail.push({
    action: 'order.status_cancelled',
    performedBy: step.input.actor.userId,
    performedAt: step.now,
    details: {
      reason: 'all items cancelled',
      previousStatus: step.existing.status,
    },
  });
  return timestamps;
}

/**
 * The shared release rule (QA P1-1): the table pack's `onSettle` (ORD-2; a
 * cancelled QR order leaves the host's session). Returns the freed table's
 * status, or null.
 */
async function settleCancelledOrder(
  tx: Tx,
  step: CancelStep,
  effects: AfterCommitEffects,
  deps: Pick<OrderItemsDeps, 'lifecycle'>,
): Promise<TableStatus | null> {
  const { existing, input } = step;
  const settle: OrderSettleContext = {
    businessId: input.actor.businessId,
    order: {
      id: input.orderId,
      orderSource: existing.orderSource,
      tableId: existing.tableId,
    },
    status: 'cancelled',
    trigger: 'lines_cancelled',
    recalledBefore: false,
    afterCommit: effects.add,
  };
  await deps.lifecycle.onSettle(tx, settle);
  return settle.table?.released ? settle.table.status : null;
}

/** Last item: the order itself is cancelled, same rule as a direct cancel. */
export async function cancelLastLine(
  tx: Tx,
  step: CancelStep,
  effects: AfterCommitEffects,
  deps: OrderItemsDeps,
): Promise<CancelTxResult> {
  const { input, existing } = step;
  await assertNothingHeld(tx, step);
  const timestamps = stampOrderCancelled(step);
  const written = await deps.withStock(
    tx,
    await deps.writeRepricedOrder(tx, existing, input.actor.userId, {
      items: step.items,
      pricing: step.pricing,
      auditTrail: step.auditTrail,
      status: 'cancelled',
      timestamps,
    }),
    stockScopeOf(input.actor, existing),
  );
  const freedStatus = await settleCancelledOrder(tx, step, effects, deps);
  await clearGatewayAttempts(tx, input.actor.businessId, input.orderId);
  return {
    ...written,
    orderCancelled: true,
    derived: null,
    previousStatus: existing.status,
    freedStatus,
  };
}

/** A line among others: the re-priced bill, the order's status follows. */
export async function cancelOneLine(
  tx: Tx,
  step: CancelStep,
  deps: OrderItemsDeps,
): Promise<CancelTxResult> {
  const { input, existing } = step;
  const derived = applyDerivedStatus(
    step.items,
    existing,
    step.auditTrail,
    deps.deriveOrderStatus,
  );
  const written = await deps.withStock(
    tx,
    await deps.writeRepricedOrder(tx, existing, input.actor.userId, {
      items: step.items,
      pricing: step.pricing,
      auditTrail: step.auditTrail,
      ...(derived && {
        status: derived.status,
        timestamps: derived.timestamps,
      }),
    }),
    stockScopeOf(input.actor, existing),
  );
  return {
    ...written,
    orderCancelled: false,
    derived,
    previousStatus: existing.status,
    freedStatus: null,
  };
}
