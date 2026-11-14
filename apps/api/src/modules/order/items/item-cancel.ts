// CH-8: OrderService.cancelItem (void a line) as named steps, in the one
// transaction `withLockedOrder` opens, in the statement order the method
// always had: the offline replay's rules → the online rules and approval →
// the line cancelled, the bill re-priced → the last line cancels the order,
// else the status rollup → re-priced write + stock; then the after-commit
// events and the freed table's floor event.
import { OrderStatusChangedEvent } from 'src/lib/events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  CancelCommit,
  CancelItemInput,
  CancelTxResult,
  LockedOrder,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { cancelLine } from './cancel-line';
import { judgeOfflineVoid, judgeRepeatedPartialVoid } from './cancel-offline';
import { cancelLastLine, cancelOneLine } from './cancel-write';
import { withRefundDue } from './item-common';

async function cancelTx(
  tx: Tx,
  commit: Omit<CancelCommit, 'result'>,
  existing: LockedOrder,
  deps: OrderItemsDeps,
): Promise<CancelTxResult> {
  const { input, effects } = commit;
  const replayed =
    (await judgeRepeatedPartialVoid(tx, input, existing)) ??
    (await judgeOfflineVoid(tx, input, existing, deps));
  if (replayed) return replayed;
  const step = await cancelLine(tx, input, existing, deps);
  const written =
    step.activeItems.length === 0
      ? await cancelLastLine(tx, step, effects, deps)
      : await cancelOneLine(tx, step, deps);
  // CQ-8: a partial void cancels its new line, not the one asked about.
  return { ...written, cancelledItemId: step.item.id };
}

/**
 * Same event the normal status path emits (notifications, delivery) when
 * the void cancelled the order or moved its status. The coupon use and
 * points were given back in the transaction.
 */
function announceOrderMove(deps: OrderItemsDeps, c: CancelCommit): void {
  const { result } = c;
  const { businessId } = c.input.actor;
  const next = result.orderCancelled ? 'cancelled' : result.derived?.status;
  if (!next) return;
  deps.events.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      businessId,
      c.input.orderId,
      result.previousStatus,
      next,
      result.order,
    ),
  );
  deps.gateway.emitOrderUpdated(businessId, result.order);
}

async function finishCancel(deps: OrderItemsDeps, c: CancelCommit) {
  const { input, result } = c;
  const { businessId } = input.actor;
  emitCatalogStockState(deps.events, businessId, result.stockStates);
  if (!input.offline?.noop && !result.replayed) {
    deps.gateway.emitItemStatusChanged(businessId, {
      orderId: input.orderId,
      itemId: result.cancelledItemId ?? input.itemId,
      status: 'cancelled',
      order: result.order,
    });
  }
  announceOrderMove(deps, c);
  // The freed table's floor event (ORD-2: queued by the table pack).
  await c.effects.run();
  return withRefundDue('Item cancelled', result);
}

export async function cancelItem(input: CancelItemInput, deps: OrderItemsDeps) {
  const effects = new AfterCommitEffects();
  const result = await deps.withLockedOrder(
    input.actor.businessId,
    input.orderId,
    (tx, existing) => cancelTx(tx, { input, effects }, existing, deps),
    input.offline,
  );
  return finishCancel(deps, { input, result, effects });
}
