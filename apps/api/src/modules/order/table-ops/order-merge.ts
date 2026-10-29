// CH-7: OrderService.mergeOrders as named steps, in the one transaction it
// always opened, in the statement order it always had: lock + load both →
// the offline replay → validate → the source unpaid → the merged bill →
// write the target and move its stock rows → cancel the source → audit;
// then the floor events, the status events and the socket.
import type { BusinessId } from '@ocopus/domain';
import { OrderStatusChangedEvent } from 'src/lib/events';
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type {
  MergeOrdersInput,
  MergeStep,
  MergeTxResult,
  OrderTableOpsDeps,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { buildMergedBill } from './merge-bill';
import {
  assertMergeable,
  assertNotSelfMerge,
  assertSourceUnpaid,
} from './merge-guards';
import { lockMergePair, mergeAlreadyApplied } from './merge-load';
import {
  cancelMergedSource,
  recordMergeAudit,
  writeMergedTarget,
} from './merge-write';

async function mergeInTx(
  tx: Tx,
  input: MergeOrdersInput,
  effects: AfterCommitEffects,
  deps: OrderTableOpsDeps,
): Promise<MergeTxResult | null> {
  const pair = await lockMergePair(tx, input);
  if (await mergeAlreadyApplied(tx, input, pair.source)) return null;
  assertMergeable(pair, deps);
  await assertSourceUnpaid(tx, input.actor.businessId, pair.source);
  const step: MergeStep = { input, pair, effects };
  const bill = buildMergedBill(pair, input, deps);
  const written = await writeMergedTarget(tx, step, bill, deps);
  await cancelMergedSource(tx, step, bill, deps);
  await recordMergeAudit(tx, step);
  const { moved } = bill;
  return {
    updated: written.order,
    sourceOrder: pair.source,
    targetMoved: moved ? { from: pair.target.status, to: moved.status } : null,
  };
}

/**
 * The source order was cancelled by the merge: same event as the normal
 * status path, so its coupon is released and loyalty reversed; and the
 * target's own move back to the kitchen, when it moved.
 */
function emitMergeStatusEvents(
  businessId: BusinessId,
  result: MergeTxResult,
  events: OrderTableOpsDeps['events'],
): void {
  const { sourceOrder, targetMoved, updated } = result;
  events.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      businessId,
      sourceOrder.id,
      sourceOrder.status,
      'cancelled',
      { ...sourceOrder, status: 'cancelled' },
    ),
  );
  if (!targetMoved || !updated) return;
  events.emit(
    'order.status_changed',
    new OrderStatusChangedEvent(
      businessId,
      updated.id,
      targetMoved.from,
      targetMoved.to,
      updated,
    ),
  );
}

async function finishMerge(
  input: MergeOrdersInput,
  result: MergeTxResult | null,
  effects: AfterCommitEffects,
  deps: OrderTableOpsDeps,
) {
  const businessId = input.actor.businessId;
  if (!result) {
    const order = await deps.prisma.order.findFirst({
      where: { id: input.targetOrderId, businessId, deletedAt: null },
    });
    return { message: 'Orders merged', order };
  }
  // The source's freed table (ORD-2: queued by the table pack).
  await effects.run();
  emitMergeStatusEvents(businessId, result, deps.events);
  deps.gateway.emitOrderUpdated(businessId, result.updated);
  return { message: 'Orders merged', order: result.updated };
}

/**
 * Merge the source order's lines into the target and cancel the source.
 * LAN-02: a merge a till captured while the outlet hub was authority gets
 * the same checks (both open, the source unpaid); its `sync_commands` row
 * commits with the merge, and a replay of a merge already in effect is a
 * no-op.
 * The answer type stays inferred, as the method's always was: the OpenAPI
 * contract is generated from it.
 */
export async function mergeOrders(
  input: MergeOrdersInput,
  deps: OrderTableOpsDeps,
) {
  assertNotSelfMerge(input.targetOrderId, input.dto.sourceOrderId);
  const effects = new AfterCommitEffects();
  const result = await deps.prisma.$transaction((tx: Tx) =>
    mergeInTx(tx, input, effects, deps),
  );
  return finishMerge(input, result, effects, deps);
}
