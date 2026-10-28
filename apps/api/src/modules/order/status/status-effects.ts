// CH-5b: everything a written status change does inside the same
// transaction, in this order: the accept hook, the sales rollup, loyalty and
// coupons, the audit row, the table, the gateway guard, a spam reject, stock.
import { markOrderSalesDays } from 'src/lib/reporting';
import { clearGatewayAttempts } from 'src/lib/payments';
import type { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  OrderStatusDeps,
  StatusTxResult,
  Tx,
  WrittenStatusStep,
} from '../interfaces/order-status.interface';
import { isAccept, isCancel, reloadOrder } from './status-facts';
import {
  closeUnpaidDetail,
  requestedDetail,
  settledTrigger,
} from './status-details';
import { recordSpamReject } from './status-spam';
import { settleTable } from './status-settle';

export interface StatusEffectsContext {
  deps: OrderStatusDeps;
  effects: AfterCommitEffects;
}

/** Accepting a dine-in QR order seats its table here (BE-OO-25): the table pack's `onAccept` (ORD-2). */
async function runAcceptHook(
  tx: Tx,
  step: WrittenStatusStep,
  ctx: StatusEffectsContext,
): Promise<void> {
  if (!isAccept(step.req, step.existing)) return;
  const { existing, req } = step;
  await ctx.deps.lifecycle.onAccept(tx, {
    businessId: req.businessId,
    order: {
      id: req.orderId,
      orderNumber: existing.orderNumber,
      orderType: existing.orderType,
      tableId: existing.tableId,
    },
    staffId: req.auditUserId,
    staffName: req.actor?.name ?? null,
    afterCommit: ctx.effects.add,
  });
}

/**
 * Loyalty and coupons (BE-CUS-19/20): a cancel gives back the coupon use and
 * redeemed points; a completion earns (in a savepoint, so a failed earn
 * never blocks completing).
 */
async function settlePromotions(
  tx: Tx,
  step: WrittenStatusStep,
  deps: OrderStatusDeps,
): Promise<void> {
  const { req, existing } = step;
  if (isCancel(req)) {
    await deps.releaseOrderPromotionsTx(
      tx,
      req.businessId,
      req.orderId,
      req.auditUserId,
      'order_cancelled',
    );
    return;
  }
  if (step.plan.target !== 'completed' || !existing.customerId) return;
  await deps.loyalty.earnOnCompletionTx(tx, req.businessId, {
    id: req.orderId,
    customerId: existing.customerId,
    status: 'completed',
    pricing: existing.pricing,
    orderNumber: existing.orderNumber,
  });
}

async function writeStatusAudit(
  tx: Tx,
  step: WrittenStatusStep,
): Promise<void> {
  const { req } = step;
  await tx.auditLog.create({
    data: {
      businessId: req.businessId,
      userId: req.auditUserId,
      action: `order.${step.plan.target}`,
      resource: 'order',
      resourceId: req.orderId,
      details: {
        orderNumber: step.existing.orderNumber,
        reason: req.dto.reason,
        ...requestedDetail(step),
        ...closeUnpaidDetail(step.plan),
        ...settledTrigger(req),
      } as object,
    },
  });
}

/** Records the side effects; returns what the after-commit step needs. */
export async function recordStatusEffects(
  tx: Tx,
  step: WrittenStatusStep,
  ctx: StatusEffectsContext,
): Promise<StatusTxResult> {
  const { req, existing } = step;
  await runAcceptHook(tx, step, ctx);
  // The rollup (BE-ANA-10): a cancel moves the day's order counts (and an
  // invoiced order's item lines). Savepointed: never blocks.
  if (isCancel(req))
    await markOrderSalesDays(tx, req.businessId, [req.orderId]);
  await settlePromotions(tx, step, ctx.deps);
  await writeStatusAudit(tx, step);
  const table = await settleTable(tx, step, ctx);
  // A cancelled order has nothing left to charge: its gateway guard goes
  // (BE-POS-06). Money a gateway still settles later is flagged for refund
  // by the settlement (order_cancelled).
  if (isCancel(req))
    await clearGatewayAttempts(tx, req.businessId, req.orderId);
  const qrPaused = await recordSpamReject(tx, step);
  // Stock follows the lines, not completion (BE-INV-07, D2): an accept takes
  // the recipes, a cancel returns (or wastes) them, completing or recalling
  // changes nothing. Idempotent under this lock.
  const stockStates = await ctx.deps.reconcileStock(tx, {
    businessId: req.businessId,
    orderId: req.orderId,
    staffId: req.auditUserId,
  });
  return {
    order: await reloadOrder(tx, req),
    previousStatus: existing.status,
    newStatus: step.writtenStatus,
    existing,
    ...table,
    qrPaused,
    stockStates,
    settleNoop: false,
  };
}
