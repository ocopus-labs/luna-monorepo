// CH-8: the line status rules every item route shares: which kitchen moves
// are allowed (ITEM_STATUS_TRANSITIONS), the kitchen-start stamp, and how the
// order's own status follows its lines (the rollup).
import { BadRequestException } from '@nestjs/common';
import { isKitchenLine } from '@ocopus/domain';
import { ITEM_STATUS_TRANSITIONS, ITEM_STATUSES } from '../config/order.config';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderTimestamps,
} from '../interfaces';
import type {
  DerivableOrder,
  DerivedOrderStatus,
  DeriveStatus,
  OrderItemsDeps,
} from '../interfaces/order-items.interface';
import type { ItemStatus } from '../interfaces/order-service.interface';

/** The order statuses whose lines the kitchen may still move or void. */
export const KITCHEN_OPEN_STATUSES = ['active', 'preparing', 'ready'];

/** The order statuses an offline KDS bump arrives too late for (a no-op). */
export const KITCHEN_DONE_STATUSES = ['serving', 'completed', 'cancelled'];

export function assertItemStatusValue(status: unknown): void {
  const known =
    typeof status === 'string' &&
    (ITEM_STATUSES as readonly string[]).includes(status);
  if (!known) {
    throw new BadRequestException(
      `status must be one of: ${ITEM_STATUSES.join(', ')}`,
    );
  }
  if (status === 'cancelled') {
    throw new BadRequestException(
      'Use the cancel-item endpoint to cancel an item (it re-prices the order).',
    );
  }
}

export function canMoveItem(from: string, to: string): boolean {
  return (ITEM_STATUS_TRANSITIONS[from] ?? []).includes(to as ItemStatus);
}

/** Ready to serve skips the kitchen: the waiter only serves it. */
export const skipsKitchenFor = (item: OrderItem, status: string): boolean =>
  !!item.readyToServe && status !== 'served';

/** A move the transition table or the line's ready-to-serve flag refuses. */
export const lineMoveRefused = (item: OrderItem, status: string): boolean =>
  !canMoveItem(item.status, status) || skipsKitchenFor(item, status);

/**
 * D3: a line's stock becomes waste once the kitchen started it. A line
 * created `ready` (no kitchen: a bottled drink) hasn't been started, so
 * cancelling or removing it returns its stock; `prepStartedAt` is stamped
 * when the kitchen moves a line out of `pending`.
 */
export function markKitchenStart(item: OrderItem, from: string): void {
  if (from !== 'pending') return;
  const unstamped = !item.prepStartedAt && item.status !== 'cancelled';
  if (unstamped) item.prepStartedAt = new Date().toISOString();
}

/** Where a derived status stamps its time on the order. */
const DERIVED_STAMP = new Map<string, keyof OrderTimestamps>([
  ['preparing', 'preparingAt'],
  ['ready', 'readyAt'],
  ['serving', 'servingAt'],
]);

/**
 * Move order status forward when item statuses say so (inside the tx): the
 * rules are `@ocopus/domain`'s `deriveOrderStatus` (through the service's
 * `deriveOrderStatus`), shared with the web app; ORD-1: a `direct`-flow type
 * never derives a kitchen state.
 */
export function applyDerivedStatus(
  items: OrderItem[],
  order: DerivableOrder,
  auditTrail: OrderAuditEntry[],
  derive: OrderItemsDeps['deriveOrderStatus'],
): DerivedOrderStatus | null {
  const derivedStatus = derive(items, order.status, order.orderType);
  if (!derivedStatus) return null;
  const timestamps = (order.timestamps ?? {}) as unknown as OrderTimestamps;
  const statusNow = new Date().toISOString();
  const stamp = DERIVED_STAMP.get(derivedStatus);
  if (stamp) Object.assign(timestamps, { [stamp]: statusNow });
  auditTrail.push({
    action: `order.auto_status_${derivedStatus}`,
    performedBy: 'system',
    performedAt: statusNow,
    details: { trigger: 'item_status_change', previousStatus: order.status },
  });
  return { status: derivedStatus, timestamps };
}

/** New kitchen lines send a ready/serving order back to the kitchen. */
function backToKitchen(
  timestamps: OrderTimestamps,
  allItems: OrderItem[],
): DerivedOrderStatus {
  delete timestamps.readyAt;
  delete timestamps.servingAt;
  const started = allItems.some(
    (i) => isKitchenLine(i) && i.status !== 'pending',
  );
  return { status: started ? 'preparing' : 'active', timestamps };
}

/**
 * The order status after lines join it (add-items, a merge), or null for
 * no change. Only a `ready`/`serving` order moves: that one had only
 * ready-to-serve lines left for the waiter. New kitchen lines send it back
 * to the kitchen (`active`, or `preparing` when the kitchen already started
 * one of its lines) and clear the stale `readyAt`/`servingAt`; ready-to-
 * serve lines alone re-derive (served water + a new cola → `ready`). An
 * `active` or `preparing` order keeps its status, as before.
 */
export function statusAfterAddingItems(
  order: { status: string; timestamps: unknown },
  newItems: readonly OrderItem[],
  allItems: OrderItem[],
  derive: DeriveStatus,
): DerivedOrderStatus | null {
  if (order.status !== 'ready' && order.status !== 'serving') return null;
  const timestamps = {
    ...((order.timestamps ?? {}) as OrderTimestamps),
  };
  const now = new Date().toISOString();
  if (newItems.some(isKitchenLine)) return backToKitchen(timestamps, allItems);
  const derived = derive(allItems, order.status);
  if (!derived) return null;
  if (derived === 'ready') timestamps.readyAt = now;
  else if (derived === 'serving') timestamps.servingAt = now;
  return { status: derived, timestamps };
}
