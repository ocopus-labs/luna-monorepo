// CH-7: a merge's writes, in its transaction: the re-priced target and its
// moved stock rows → the cancelled source (promotions back, its table) →
// the audit row and the offline command.
import { markOrderSalesDays } from 'src/lib/reporting';
import type { OrderTimestamps } from '../interfaces';
import type {
  MergedBill,
  MergeStep,
  OrderTableOpsDeps,
  RepricedWriteResult,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { offlineStamp } from './offline-stamp';
import { repointStockRows } from './repoint-stock';

export async function writeMergedTarget(
  tx: Tx,
  step: MergeStep,
  bill: MergedBill,
  deps: OrderTableOpsDeps,
): Promise<RepricedWriteResult> {
  const { target, source } = step.pair;
  const { moved } = bill;
  const written = await deps.writeRepricedOrder(
    tx,
    target,
    step.input.actor.userId,
    {
      items: bill.mergedItems,
      pricing: bill.pricing,
      auditTrail: bill.targetAudit,
      ...(moved && { status: moved.status, timestamps: moved.timestamps }),
    },
  );
  // The moved lines' stock rows follow them (phase A follow-up): the
  // ledger, wastage log and refund restock read them by order.
  await repointStockRows(tx, {
    businessId: step.input.actor.businessId,
    fromOrderId: source.id,
    toOrderId: target.id,
    lineIds: bill.sourceItems.map((i) => i.id),
  });
  return written;
}

export async function cancelMergedSource(
  tx: Tx,
  step: MergeStep,
  bill: MergedBill,
  deps: OrderTableOpsDeps,
): Promise<void> {
  const { input, pair } = step;
  const { target, source } = pair;
  const businessId = input.actor.businessId;
  const staffId = input.actor.userId;
  // The source is cancelled by the merge: its coupon use and points come
  // back now, in this transaction (BE-CUS-20).
  await deps.releaseOrderPromotionsTx(
    tx,
    businessId,
    source.id,
    staffId,
    'order_cancelled',
  );
  const sourceTimestamps = source.timestamps as unknown as OrderTimestamps;
  sourceTimestamps.cancelledAt = bill.now;
  await tx.order.updateMany({
    where: { id: input.dto.sourceOrderId, businessId },
    data: {
      status: 'cancelled',
      balanceDue: 0,
      // OFF-03a (offline-write-brief §4.4): a round, KOT or payment a
      // device captured offline for the source is redirected here.
      mergedIntoOrderId: input.targetOrderId,
      timestamps: sourceTimestamps as unknown as object,
      auditTrail: bill.sourceAudit as unknown as object[],
    },
  });
  await markOrderSalesDays(tx, businessId, [input.dto.sourceOrderId]);
  // The source's table, in this transaction (QA P1-2): the table pack's
  // `onMerge` frees it only when no open order is left on it (ORD-2).
  await deps.lifecycle.onMerge(tx, {
    businessId,
    source: { id: source.id, tableId: source.tableId },
    target: { id: target.id, tableId: target.tableId },
    staffId,
    afterCommit: step.effects.add,
  });
}

export async function recordMergeAudit(tx: Tx, step: MergeStep): Promise<void> {
  const { input } = step;
  const { target, source } = step.pair;
  await tx.auditLog.create({
    data: {
      businessId: input.actor.businessId,
      userId: input.actor.userId,
      action: 'order.merge',
      resource: 'order',
      resourceId: input.targetOrderId,
      details: {
        sourceOrderId: source.id,
        sourceOrderNumber: source.orderNumber,
        targetOrderNumber: target.orderNumber,
        ...offlineStamp(input.offline),
      } as object,
    },
  });
  if (input.offline) {
    await input.offline.commit(tx, { orderId: input.targetOrderId });
  }
}
