// CH-8: what a kitchen-status change writes (the lines, the trail, a derived
// order status) and what it announces after commit.
import type { BusinessId, OrderId } from '@ocopus/domain';
import { OrderStatusChangedEvent } from 'src/lib/events';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  DerivedOrderStatus,
  ItemStatusTxResult,
  OrderItemsDeps,
  OrderWithTable,
  Tx,
} from '../interfaces/order-items.interface';
import { reReadOrder } from './item-common';

/** The order a status change is written to. */
interface OrderRef {
  businessId: BusinessId;
  orderId: OrderId;
}

/** The lines and trail after the moves, and the order status they derive. */
interface LineStatusWrite {
  items: OrderItem[];
  auditTrail: OrderAuditEntry[];
  derived: DerivedOrderStatus | null;
}

/** One write of the moved lines (and the derived status), then the re-read. */
export async function writeLineStatuses(
  tx: Tx,
  ref: OrderRef,
  write: LineStatusWrite,
): Promise<OrderWithTable | null> {
  const { items, auditTrail, derived } = write;
  await tx.order.updateMany({
    where: { id: ref.orderId, businessId: ref.businessId },
    data: {
      items: items as unknown as object[],
      auditTrail: auditTrail as unknown as object[],
      ...(derived && {
        status: derived.status,
        timestamps: derived.timestamps as unknown as object,
      }),
    },
  });
  return reReadOrder(tx, ref.businessId, ref.orderId);
}

/** The change's caller: who it is, and on which order. */
interface StatusCaller {
  actor: { businessId: BusinessId };
  orderId: OrderId;
}

/**
 * After commit, when the lines moved the order: the status event, the order's
 * socket event and, for the last line served (or, CQ-23, ready), the settled
 * close (QA P0-1: a paid order whose kitchen is done closes, as the KDS
 * Complete would; `closesOnSettle` decides under the order lock).
 */
export async function announceItemStatus(
  deps: Pick<OrderItemsDeps, 'events' | 'gateway' | 'closeWhenSettled'>,
  caller: StatusCaller,
  result: ItemStatusTxResult,
  opts: { closeOnServing: boolean },
): Promise<void> {
  const { derived } = result;
  if (!derived) return;
  const { businessId } = caller.actor;
  const { orderId } = caller;
  deps.events.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      businessId,
      orderId,
      result.previousStatus,
      derived.status,
      result.order,
    ),
  );
  deps.gateway.emitOrderUpdated(businessId, result.order);
  if (!opts.closeOnServing) return;
  // CQ-23 (PD-14): every line ready closes a paid takeaway too.
  if (derived.status !== 'serving' && derived.status !== 'ready') return;
  await deps.closeWhenSettled({ businessId, orderId, cause: 'settlement' });
}
