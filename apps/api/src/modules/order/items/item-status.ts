// CH-8: OrderService.updateItemStatus (one line, from the KDS / floor) as
// named steps, in the one transaction `withLockedOrder` opens: the order's
// lines are still the kitchen's → the line → an idempotent re-send → the
// transition table → the line moves → the order's status follows (rollup) →
// one write; then the after-commit events (`item-status-finish.ts`).
import { BadRequestException } from '@nestjs/common';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  ItemStatusInput,
  ItemStatusTxResult,
  LockedOrder,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { findLine, reReadOrder } from './item-common';
import { announceItemStatus, writeLineStatuses } from './item-status-finish';
import {
  applyDerivedStatus,
  assertItemStatusValue,
  canMoveItem,
  KITCHEN_OPEN_STATUSES,
  markKitchenStart,
  skipsKitchenFor,
} from './item-transitions';

/** The order's lines are still the kitchen's to move (else a 400). */
export function assertKitchenOpen(existing: LockedOrder): void {
  if (!KITCHEN_OPEN_STATUSES.includes(existing.status)) {
    throw new BadRequestException(
      `Cannot modify items on an order with status '${existing.status}'`,
    );
  }
}

/**
 * ORD-08: `served` and `cancelled` are terminal, so a cancelled (and already
 * re-priced) item can never be brought back for free.
 */
function assertLineMove(item: OrderItem, status: string): void {
  if (!canMoveItem(item.status, status)) {
    throw new BadRequestException(
      `Cannot move an item from '${item.status}' to '${status}'`,
    );
  }
  if (skipsKitchenFor(item, status)) {
    throw new BadRequestException(
      'This item is ready to serve and skips the kitchen. It can only be marked served.',
    );
  }
}

async function itemStatusTx(
  tx: Tx,
  input: ItemStatusInput,
  existing: LockedOrder,
  derive: OrderItemsDeps['deriveOrderStatus'],
): Promise<ItemStatusTxResult> {
  const { actor, orderId, itemId, status } = input;
  assertKitchenOpen(existing);
  const items = existing.items as unknown as OrderItem[];
  const item = findLine(items, itemId);
  const previousStatus = existing.status;
  const oldStatus = item.status;
  if (oldStatus === status) {
    // Idempotent re-send from a KDS: nothing to change.
    const order = await reReadOrder(tx, actor.businessId, orderId);
    return { order, derived: null, previousStatus };
  }
  assertLineMove(item, status);
  item.status = status;
  markKitchenStart(item, oldStatus);

  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: 'order.item_status_updated',
    performedBy: actor.userId,
    performedAt: new Date().toISOString(),
    details: { itemId, oldStatus, newStatus: status },
  });
  const derived = applyDerivedStatus(items, existing, auditTrail, derive);
  const ref = { businessId: actor.businessId, orderId };
  const order = await writeLineStatuses(tx, ref, {
    items,
    auditTrail,
    derived,
  });
  return { order, derived, previousStatus };
}

/**
 * Item status changes from the KDS / floor, enforced against
 * ITEM_STATUS_TRANSITIONS. Cancelling goes through cancelItem, which
 * re-prices.
 */
export async function updateItemStatus(
  input: ItemStatusInput,
  deps: OrderItemsDeps,
) {
  assertItemStatusValue(input.status);
  const result = await deps.withLockedOrder(
    input.actor.businessId,
    input.orderId,
    (tx, existing) => itemStatusTx(tx, input, existing, deps.deriveOrderStatus),
  );
  deps.gateway.emitItemStatusChanged(input.actor.businessId, {
    orderId: input.orderId,
    itemId: input.itemId,
    status: input.status,
    order: result.order,
  });
  await announceItemStatus(deps, input, result, { closeOnServing: true });
  return { message: 'Item status updated', order: result.order };
}
