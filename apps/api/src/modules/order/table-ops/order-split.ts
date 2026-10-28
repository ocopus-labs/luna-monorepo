// CH-7: OrderService.splitOrder as named steps, in the statement order it
// always had: the preview read (every line moving is a transfer) → the
// table pack's target check → under the source's lock: validate → re-price
// both halves (the paid amount still covered) → write the source → create
// the new order, move its stock rows → audit; then its table session and
// the sockets.
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type { OrderSplitContext } from 'src/lib/orders/order-lifecycle';
import { NotFoundException } from '@nestjs/common';
import type { OrderAuditEntry, OrderItem, OrderPricing } from '../interfaces';
import type {
  CheckedSplit,
  LockedOrder,
  OrderTableOpsDeps,
  SplitOrderInput,
  SplitOrderResult,
  SplitStep,
  SplitTxResult,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { createSplitOrder } from './split-new-order';
import {
  assertSplittable,
  partitionSplitLines,
  requireSplitTarget,
} from './split-guards';
import {
  assertPaidStillCovered,
  liveLines,
  splitOffPricing,
} from './split-pricing';

/** Every line would move: that's a transfer. */
async function splitMovesEverything(
  input: SplitOrderInput,
  deps: OrderTableOpsDeps,
): Promise<boolean> {
  const preview = await deps.prisma.order.findFirst({
    where: {
      id: input.orderId,
      businessId: input.actor.businessId,
      deletedAt: null,
    },
    select: { items: true },
  });
  if (!preview) throw new NotFoundException('Order not found');
  const previewItems = preview.items as unknown as OrderItem[];
  return !previewItems.some((i) => !input.dto.itemIds.includes(i.id));
}

/**
 * ORD-2: the table pack's `beforeSplit` checks the target (available or
 * reserved) and starts its session for the new order after commit.
 */
async function checkSplitTarget(
  input: SplitOrderInput,
  deps: OrderTableOpsDeps,
): Promise<CheckedSplit> {
  const effects = new AfterCommitEffects();
  const split: OrderSplitContext = {
    businessId: input.actor.businessId,
    targetTableId: input.dto.targetTableId,
    staffId: input.actor.userId,
    staffName: input.actor.name,
    afterCommit: effects.add,
  };
  await deps.lifecycle.beforeSplit(split);
  return { split, target: requireSplitTarget(split), effects };
}

/** The source keeps the other lines, its trail notes what left. */
async function writeSplitSource(
  tx: Tx,
  step: SplitStep,
  priced: { pricing: OrderPricing; paidOnSource: number },
  deps: OrderTableOpsDeps,
) {
  const { input, source } = step;
  const sourceAudit = source.auditTrail as unknown as OrderAuditEntry[];
  sourceAudit.push({
    action: 'order.split_out',
    performedBy: input.actor.userId,
    performedAt: step.now,
    details: {
      itemIds: input.dto.itemIds,
      targetTableId: input.dto.targetTableId,
      targetTableNumber: step.target.tableNumber,
      paidOnSource: priced.paidOnSource,
    },
  });
  return deps.writeRepricedOrder(tx, source, input.actor.userId, {
    items: step.lines.itemsToKeep,
    pricing: priced.pricing,
    auditTrail: sourceAudit,
  });
}

async function splitInTx(
  tx: Tx,
  base: Omit<SplitStep, 'lines' | 'now'>,
  deps: OrderTableOpsDeps,
): Promise<SplitTxResult> {
  const { input, source } = base;
  assertSplittable(source, deps);
  const lines = partitionSplitLines(source, input.dto.itemIds);
  const step: SplitStep = { ...base, lines, now: new Date().toISOString() };
  const existing = source.pricing as unknown as OrderPricing;
  const pricing = deps.repriceFrom(existing, liveLines(lines.itemsToKeep));
  const paidOnSource = await assertPaidStillCovered(tx, source, pricing);
  const newPricing = splitOffPricing(existing, lines.itemsToMove, deps);
  const written = await writeSplitSource(
    tx,
    step,
    { pricing, paidOnSource },
    deps,
  );
  const newOrder = await createSplitOrder(tx, step, newPricing);
  return { updatedSource: written.order, newOrder };
}

async function finishSplit(
  input: SplitOrderInput,
  checked: CheckedSplit,
  result: SplitTxResult,
  deps: OrderTableOpsDeps,
): Promise<SplitOrderResult> {
  const businessId = input.actor.businessId;
  // Start session on target table (ORD-2: queued by the table pack).
  checked.split.newOrder = {
    id: result.newOrder.id,
    orderNumber: result.newOrder.orderNumber,
  };
  await checked.effects.run();
  deps.gateway.emitOrderUpdated(businessId, result.updatedSource);
  deps.gateway.emitOrderCreated(businessId, result.newOrder);
  return {
    message: 'Order split',
    sourceOrder: result.updatedSource,
    newOrder: result.newOrder,
  };
}

/** Move some lines of an open order onto a new order at another table. */
export async function splitOrder(
  input: SplitOrderInput,
  deps: OrderTableOpsDeps,
): Promise<SplitOrderResult> {
  const { actor, orderId, dto } = input;
  if (await splitMovesEverything(input, deps)) {
    return deps.transferOrder(actor.businessId, orderId, actor.userId, {
      targetTableId: dto.targetTableId,
    });
  }
  const checked = await checkSplitTarget(input, deps);
  const result = await deps.withLockedOrder(
    actor.businessId,
    orderId,
    (tx: Tx, source: LockedOrder) =>
      splitInTx(tx, { input, source, target: checked.target }, deps),
  );
  return finishSplit(input, checked, result, deps);
}
