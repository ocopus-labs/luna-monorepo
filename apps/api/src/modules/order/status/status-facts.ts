// CH-5b: small facts about a locked order and a status request, shared by
// the steps of the status pipeline.
import { deriveOrderPaymentState, loadOrderPayments } from 'src/lib/payments';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type { OrderItem } from '../interfaces';
import type {
  LockedOrder,
  OrderStatusDeps,
  OrderWithTable,
  StatusRequest,
  StatusTxResult,
  Tx,
} from '../interfaces/order-status.interface';

/** The order's total as stored on its pricing. */
export function orderTotal(order: { pricing: unknown }): number {
  return Number((order.pricing as { total?: unknown } | null)?.total ?? 0);
}

/** Paid / due on the order now, from its payment rows (one statement). */
export async function paymentStateOf(tx: Tx, existing: LockedOrder) {
  return deriveOrderPaymentState(
    orderTotal(existing),
    await loadOrderPayments(tx, existing),
  );
}

/**
 * A live (not voided) line the kitchen already has. CH-FX1: the one rule for
 * a cancel online and offline; a voided line doesn't make the cancel a
 * manager's call (`lineSentToKitchen` already says no for one; the explicit
 * status check keeps that true whatever the dep does).
 */
export function liveLineSentToKitchen(
  existing: LockedOrder,
  deps: Pick<OrderStatusDeps, 'lineSentToKitchen'>,
): boolean {
  return (existing.items as unknown as OrderItem[]).some(
    (i) => i.status !== 'cancelled' && deps.lineSentToKitchen(existing, i),
  );
}

/** A mark on the order's timestamps (`rejectingAt`, `recalledAt`, …). */
export function orderMark(existing: { timestamps: unknown }, key: string) {
  return (existing.timestamps as Record<string, unknown> | null)?.[key];
}

/** Staff (or the system) accepting a waiting order. */
export function isAccept(req: StatusRequest, existing: LockedOrder): boolean {
  return existing.status === 'pending_approval' && req.dto.status === 'active';
}

export function isCancel(req: StatusRequest): boolean {
  return req.dto.status === 'cancelled';
}

/** The order as the status routes answer it, read again in the transaction. */
export function reloadOrder(
  tx: Tx,
  req: Pick<StatusRequest, 'orderId' | 'businessId'>,
): Promise<OrderWithTable | null> {
  return tx.order.findFirst({
    where: { id: req.orderId, businessId: req.businessId },
    include: ORDER_TABLE_INCLUDE,
  });
}

/** Nothing moved: the order stays as it was. */
export function unchangedOutcome(
  existing: LockedOrder,
  order: OrderWithTable | null,
  settleNoop: boolean,
): StatusTxResult {
  return {
    order,
    previousStatus: existing.status,
    newStatus: existing.status,
    existing,
    tableFreed: false,
    freedStatus: null,
    qrPaused: false,
    stockStates: [],
    settleNoop,
  };
}

/**
 * OFF-03a: a replayed change the server is already at (or can't apply
 * without undoing anything): `replayed`, the order as it is.
 */
export async function offlineNoopOutcome(
  tx: Tx,
  req: StatusRequest,
  existing: LockedOrder,
): Promise<StatusTxResult> {
  if (req.offline) req.offline.noop = true;
  return unchangedOutcome(existing, await reloadOrder(tx, req), false);
}
