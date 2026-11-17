// CH-5b: free the table when the order closes, only within this tenant
// (ORD-11), through the table pack's `onSettle` (ORD-2: one release rule
// for every path, QA P1-1; kitchen done, `serving`, never frees it).
import type { TableStatus } from '@ocopus/domain';
import type { OrderSettleContext } from 'src/lib/orders/order-lifecycle';
import type {
  LockedOrder,
  Tx,
  WrittenStatusStep,
} from '../interfaces/order-status.interface';
import type { StatusEffectsContext } from './status-effects';

export interface TableSettleOutcome {
  tableFreed: boolean;
  freedStatus: TableStatus | null;
}

const NOT_FREED: TableSettleOutcome = { tableFreed: false, freedStatus: null };

/**
 * A recalled order (BE-ORD-08) deducted its stock on its first completion.
 * Its recall re-seated the table when it was free (QA P1-5, `recallTable:
 * 'reseated'`), so closing it again frees it again; a recall that found the
 * table taken (or one from before that rule) leaves the table to whoever is
 * there.
 */
function recalledBefore(existing: LockedOrder): boolean {
  const marks = existing.timestamps as {
    recalledAt?: unknown;
    recallTable?: unknown;
  } | null;
  return Boolean(marks?.recalledAt) && marks?.recallTable !== 'reseated';
}

/**
 * Not again for a recalled order: another party may be seated there by now.
 * Not while another order on the table is still open either (a second
 * round). A cancelled QR order doesn't free a table the host seated (a
 * reject, a spam reject, an expiry, the customer's own cancel): the party is
 * still there (BE-OO-25). One whose accept seated the table frees it like
 * any other order. The pack decides; this passes the facts.
 */
export async function settleTable(
  tx: Tx,
  step: WrittenStatusStep,
  ctx: StatusEffectsContext,
): Promise<TableSettleOutcome> {
  const target = step.plan.target;
  if (target !== 'completed' && target !== 'cancelled') return NOT_FREED;
  const { req, existing } = step;
  const settle: OrderSettleContext = {
    businessId: req.businessId,
    order: {
      id: req.orderId,
      orderSource: existing.orderSource,
      tableId: existing.tableId,
    },
    status: target,
    trigger: 'status',
    recalledBefore: recalledBefore(existing),
    settledClose: req.settledClose === true,
    afterCommit: ctx.effects.add,
  };
  await ctx.deps.lifecycle.onSettle(tx, settle);
  if (!settle.table?.released) return NOT_FREED;
  return { tableFreed: true, freedStatus: settle.table.status };
}
