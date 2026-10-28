// CH-8: OrderService.bulkUpdateItemStatuses (a KDS bump of several lines) as
// named steps, in the one transaction `withLockedOrder` opens: the order's
// lines are still the kitchen's (an offline bump on a finished order is a
// no-op) → each line moved, skipped or refused → nothing found / nothing
// moved → the order's status follows (rollup) → one write; then the
// after-commit events.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OFFLINE_ITEM_STATUS_RANK } from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderAuditEntry, OrderItem } from '../interfaces';
import type {
  BulkItemStatusInput,
  BulkStatusTxResult,
  LineMoves,
  LockedOrder,
  OrderItemsDeps,
  Tx,
} from '../interfaces/order-items.interface';
import { reReadOrder } from './item-common';
import { announceItemStatus, writeLineStatuses } from './item-status-finish';
import { assertKitchenOpen } from './item-status';
import {
  applyDerivedStatus,
  assertItemStatusValue,
  KITCHEN_DONE_STATUSES,
  KITCHEN_OPEN_STATUSES,
  lineMoveRefused,
  markKitchenStart,
} from './item-transitions';

/** What a bump does to one line. */
type BumpVerdict = 'unchanged' | 'refused' | 'move';

/** Offline: never move a line backwards (the server's later state wins). */
function offlineBehind(
  item: OrderItem,
  status: string,
  offline: OfflineContext | undefined,
): boolean {
  if (!offline) return false;
  const current = OFFLINE_ITEM_STATUS_RANK[item.status] ?? 99;
  return current >= (OFFLINE_ITEM_STATUS_RANK[status] ?? -1);
}

/**
 * Already there or (offline) past it: unchanged. Not allowed (a cancelled or
 * served item): refused, skipped rather than failing the whole KDS bump.
 */
function bumpVerdict(
  item: OrderItem,
  status: string,
  offline: OfflineContext | undefined,
): BumpVerdict {
  if (item.status === status) return 'unchanged';
  if (offlineBehind(item, status, offline)) return 'unchanged';
  if (lineMoveRefused(item, status)) return 'refused';
  return 'move';
}

/** The bump applied to the order's lines, each move on the trail. */
function moveLines(
  input: BulkItemStatusInput,
  items: OrderItem[],
  auditTrail: OrderAuditEntry[],
): LineMoves {
  const { status, offline } = input;
  const now = new Date().toISOString();
  const moves: LineMoves = { found: 0, updatedItemIds: [], skippedItemIds: [] };
  for (const id of input.itemIds) {
    const item = items.find((i) => i.id === id);
    if (!item) continue;
    moves.found += 1;
    const verdict = bumpVerdict(item, status, offline);
    if (verdict === 'refused') moves.skippedItemIds.push(id);
    if (verdict !== 'move') continue;
    const oldStatus = item.status;
    item.status = status;
    markKitchenStart(item, oldStatus);
    moves.updatedItemIds.push(id);
    auditTrail.push({
      action: 'order.item_status_updated',
      performedBy: input.actor.userId,
      performedAt: now,
      details: { itemId: id, oldStatus, newStatus: status },
    });
  }
  return moves;
}

/** A replayed bump that changes nothing: answered `replayed`, never an error. */
async function offlineNoop(
  tx: Tx,
  input: BulkItemStatusInput,
  existing: LockedOrder,
  moves: Omit<LineMoves, 'found'>,
): Promise<BulkStatusTxResult> {
  input.offline.noop = true;
  return {
    order: await reReadOrder(tx, input.actor.businessId, input.orderId),
    derived: null,
    previousStatus: existing.status,
    updatedItemIds: moves.updatedItemIds,
    skippedItemIds: moves.skippedItemIds,
  };
}

/** An offline bump on an order the server already finished (served/closed). */
function arrivesAfterKitchen(
  input: BulkItemStatusInput,
  existing: LockedOrder,
): boolean {
  if (KITCHEN_OPEN_STATUSES.includes(existing.status)) return false;
  return !!input.offline && KITCHEN_DONE_STATUSES.includes(existing.status);
}

function assertFound(m: LineMoves): void {
  if (m.found === 0) {
    throw new NotFoundException('No matching items found in order');
  }
}

function assertNotAllRefused(input: BulkItemStatusInput, m: LineMoves): void {
  if (m.updatedItemIds.length === 0 && m.skippedItemIds.length > 0) {
    throw new BadRequestException(
      `None of these items can be moved to '${input.status}'`,
    );
  }
}

async function bulkStatusTx(
  tx: Tx,
  input: BulkItemStatusInput,
  existing: LockedOrder,
  derive: OrderItemsDeps['deriveOrderStatus'],
): Promise<BulkStatusTxResult> {
  if (arrivesAfterKitchen(input, existing)) {
    return offlineNoop(tx, input, existing, {
      updatedItemIds: [],
      skippedItemIds: [],
    });
  }
  assertKitchenOpen(existing);
  const items = existing.items as unknown as OrderItem[];
  const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
  const moves = moveLines(input, items, auditTrail);
  assertFound(moves);
  if (input.offline && moves.updatedItemIds.length === 0) {
    return offlineNoop(tx, input, existing, moves);
  }
  assertNotAllRefused(input, moves);

  const derived = applyDerivedStatus(items, existing, auditTrail, derive);
  const ref = { businessId: input.actor.businessId, orderId: input.orderId };
  const order = await writeLineStatuses(tx, ref, {
    items,
    auditTrail,
    derived,
  });
  return {
    order,
    derived,
    previousStatus: existing.status,
    updatedItemIds: moves.updatedItemIds,
    skippedItemIds: moves.skippedItemIds,
  };
}

function assertBumpRequest(input: BulkItemStatusInput): void {
  assertItemStatusValue(input.status);
  if (!Array.isArray(input.itemIds) || input.itemIds.length === 0) {
    throw new BadRequestException('itemIds must be a non-empty array');
  }
}

export async function bulkUpdateItemStatuses(
  input: BulkItemStatusInput,
  deps: OrderItemsDeps,
) {
  assertBumpRequest(input);
  const { businessId } = input.actor;
  const result = await deps.withLockedOrder(
    businessId,
    input.orderId,
    (tx, existing) => bulkStatusTx(tx, input, existing, deps.deriveOrderStatus),
    input.offline,
  );
  const { updatedItemIds, skippedItemIds } = result;
  if (updatedItemIds.length > 0 || !input.offline) {
    deps.gateway.emitItemStatusChanged(businessId, {
      orderId: input.orderId,
      itemId: updatedItemIds.join(','),
      status: input.status,
      order: result.order,
    });
  }
  const closeOnServing = !input.offline;
  await announceItemStatus(deps, input, result, { closeOnServing });
  return {
    message: `${updatedItemIds.length} item(s) status updated`,
    order: result.order,
    ...(skippedItemIds.length > 0 && { skippedItemIds }),
  };
}
