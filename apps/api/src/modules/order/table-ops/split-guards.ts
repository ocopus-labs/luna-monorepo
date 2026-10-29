// CH-7: what must hold before some lines split off onto a new order.
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { OrderSplitContext } from 'src/lib/orders/order-lifecycle';
import { assertAppOrderEditable } from '../order-aggregator';
import type { OrderItem } from '../interfaces';
import type {
  LockedOrder,
  OrderTableOpsDeps,
  SplitLines,
} from '../interfaces/order-table-ops.interface';

/** Statuses a split may start from. */
const SPLITTABLE_STATUSES = ['active', 'preparing', 'ready'];

/** The table pack accepted the target (`beforeSplit`), else 404. */
export function requireSplitTarget(split: OrderSplitContext): {
  tableNumber: string;
} {
  if (!split.target) {
    throw new NotFoundException(
      `Table with ID ${split.targetTableId} not found`,
    );
  }
  return split.target;
}

function wasRecalled(source: LockedOrder): boolean {
  return Boolean(
    (source.timestamps as { recalledAt?: unknown } | null)?.recalledAt,
  );
}

export function assertSplittable(
  source: LockedOrder,
  deps: Pick<OrderTableOpsDeps, 'assertInvoiceNotIssued'>,
): void {
  assertAppOrderEditable(source);
  deps.assertInvoiceNotIssued(source);
  if (!SPLITTABLE_STATUSES.includes(source.status)) {
    throw new BadRequestException(`Cannot split a ${source.status} order`);
  }
  // Its stock was deducted on the first completion; a split-off order
  // would deduct the moved items again (BE-ORD-08).
  if (wasRecalled(source)) {
    throw new ConflictException({
      code: 'ORDER_RECALL_NOT_ALLOWED',
      message:
        'This order was recalled after it was completed, so it can’t be split. Complete it again.',
      details: { status: source.status },
    });
  }
}

/**
 * The named lines move; at least one must move (CH-FX2: and be live, not
 * cancelled) and one must stay.
 */
export function partitionSplitLines(
  source: LockedOrder,
  itemIds: string[],
): SplitLines {
  const allItems = source.items as unknown as OrderItem[];
  const itemsToMove = allItems.filter((i) => itemIds.includes(i.id));
  const itemsToKeep = allItems.filter((i) => !itemIds.includes(i.id));
  if (itemsToMove.length === 0) {
    throw new BadRequestException('No matching items found to split');
  }
  // CH-FX2: cancelled lines alone would make an empty order, settled and
  // invoiced as it is made.
  if (!itemsToMove.some((i) => i.status !== 'cancelled')) {
    throw new BadRequestException({
      code: 'ORDER_SPLIT_NOTHING_TO_MOVE',
      message:
        'Every item picked was cancelled. Pick at least one item still on the bill.',
    });
  }
  if (itemsToKeep.length === 0) {
    throw new ConflictException(
      'The order changed while splitting. Refresh and try again.',
    );
  }
  return { itemsToMove, itemsToKeep };
}
