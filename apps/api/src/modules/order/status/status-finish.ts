// CH-5b: after the commit. Events: listeners handle WebSocket, loyalty,
// coupons and notifications asynchronously. Loyalty is awarded by the
// order.completed job alone (idempotent on earn:<orderId>); there is no
// inline award.
import type { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OrderCompletedEvent,
  OrderStatusChangedEvent,
  emitTableUpdated,
} from 'src/lib/events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import type { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  StatusRequest,
  StatusTxResult,
  UpdateOrderStatusResult,
} from '../interfaces/order-status.interface';

/**
 * OFF-03a: a replayed status the server was already at; QA P0-1: a
 * settle-close on an order that isn't kitchen done (or not settled after
 * all). Nothing moved.
 */
const nothingMoved = (req: StatusRequest, result: StatusTxResult) =>
  Boolean(req.offline?.noop) || result.settleNoop;

function emitStatusEvents(
  events: EventEmitter2,
  req: StatusRequest,
  result: StatusTxResult,
): void {
  emitCatalogStockState(events, req.businessId, result.stockStates);
  events.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      req.businessId,
      req.orderId,
      result.previousStatus,
      result.newStatus,
      result.order,
    ),
  );
  if (result.newStatus !== 'completed') return;
  const { existing } = result;
  events.emit(
    'order.completed',
    new OrderCompletedEvent(
      req.businessId,
      req.orderId,
      existing.orderNumber,
      existing.customerId,
      Number((existing.pricing as { total?: unknown } | null)?.total || 0),
    ),
  );
}

/** BE-OO-29: the table whose QR ordering a spam reject paused. */
function announceQrPause(
  events: EventEmitter2,
  req: StatusRequest,
  result: StatusTxResult,
): void {
  const tableId = result.existing.tableId;
  if (!result.qrPaused || !tableId) return;
  emitTableUpdated(
    events,
    req.businessId,
    tableId,
    result.order?.table?.status ??
      (result.tableFreed ? 'available' : 'occupied'),
    'qr',
  );
}

export async function finishStatusChange(
  events: EventEmitter2,
  req: StatusRequest,
  result: StatusTxResult,
  effects: AfterCommitEffects,
): Promise<UpdateOrderStatusResult> {
  if (nothingMoved(req, result)) {
    return { message: `Order ${result.newStatus}`, order: result.order };
  }
  emitStatusEvents(events, req, result);
  // ORD-2: the floor events the table pack queued (a freed table, a table an
  // accept seated) and a seated booking's link, best effort.
  await effects.run();
  announceQrPause(events, req, result);
  return {
    message: `Order ${req.dto.status}`,
    order: result.order,
    ...(result.qrPaused && { tableQrPaused: true }),
  };
}
