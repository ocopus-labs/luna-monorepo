// CH-7: OrderService.transferOrder as named steps, in the one transaction
// `withLockedOrder` opens, in the statement order the method always had:
// load + lock → validate → the table pack's target check → the order row
// moves → both tables move → audit; then the floor events and the socket.
import { AfterCommitEffects } from 'src/lib/orders/order-lifecycle';
import type { OrderTransferContext } from 'src/lib/orders/order-lifecycle';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type { OrderAuditEntry } from '../interfaces';
import type {
  CheckedTransfer,
  LockedOrder,
  OrderTableOpsDeps,
  TransferOrderInput,
  TransferStep,
  TransferTxResult,
  Tx,
} from '../interfaces/order-table-ops.interface';
import { offlineStamp } from './offline-stamp';
import {
  assertTransferable,
  requireTransferTarget,
  transferAlreadyApplied,
} from './transfer-guards';

/** ORD-2: what the table pack checks (`beforeTransfer`) and moves (`onTransfer`). */
function transferContext(
  step: TransferStep,
  sourceTableId: string,
): OrderTransferContext {
  const { input, order } = step;
  return {
    businessId: input.actor.businessId,
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      staffName: order.staffName ?? null,
      customerInfo: order.customerInfo,
    },
    sourceTableId,
    targetTableId: input.dto.targetTableId,
    staffId: input.actor.userId,
    afterCommit: step.effects.add,
  };
}

/** The order's own trail names both tables. */
function pushTransferTrail(t: CheckedTransfer): OrderAuditEntry[] {
  const { input, order } = t;
  const auditTrail = order.auditTrail as unknown as OrderAuditEntry[];
  auditTrail.push({
    action: 'order.transferred',
    performedBy: input.actor.userId,
    performedAt: new Date().toISOString(),
    details: {
      fromTableId: t.transfer.sourceTableId,
      fromTableNumber: order.tableNumber,
      toTableId: input.dto.targetTableId,
      toTableNumber: t.target.tableNumber,
      ...offlineStamp(input.offline),
    },
  });
  return auditTrail;
}

async function writeTransfer(
  tx: Tx,
  t: CheckedTransfer,
  deps: OrderTableOpsDeps,
): Promise<TransferTxResult> {
  const { input, order, transfer } = t;
  const auditTrail = pushTransferTrail(t);
  const updated = await tx.order.update({
    where: { id: input.orderId },
    data: {
      tableId: input.dto.targetTableId,
      tableNumber: t.target.tableNumber,
      auditTrail: auditTrail as unknown as object[],
    },
    include: ORDER_TABLE_INCLUDE,
  });
  // Both tables move with the order, in this transaction (QA P1-2).
  await deps.lifecycle.onTransfer(tx, transfer);
  await tx.auditLog.create({
    data: {
      businessId: input.actor.businessId,
      userId: input.actor.userId,
      action: 'order.transfer',
      resource: 'order',
      resourceId: input.orderId,
      details: {
        orderNumber: order.orderNumber,
        fromTableId: transfer.sourceTableId,
        toTableId: input.dto.targetTableId,
        ...transfer.audit,
      } as object,
    },
  });
  return { updated, order };
}

/**
 * The transfer under the order's lock (CH-FX2: a split that moves every
 * line runs it under the split's lock).
 */
export async function transferInTx(
  tx: Tx,
  step: TransferStep,
  deps: OrderTableOpsDeps,
): Promise<TransferTxResult | null> {
  const sourceTableId = assertTransferable(step.order);
  if (transferAlreadyApplied(step.input, sourceTableId)) return null;
  // ORD-2: the table pack checks the target (available or reserved,
  // `beforeTransfer`), then, once the order row moved, frees the source
  // and seats the target in this transaction (`onTransfer`).
  const transfer = transferContext(step, sourceTableId);
  await deps.lifecycle.beforeTransfer(tx, transfer);
  const target = requireTransferTarget(transfer);
  return writeTransfer(tx, { ...step, transfer, target }, deps);
}

/** After commit: the floor events and the socket, and the answer. */
export async function finishTransfer(
  input: TransferOrderInput,
  moved: TransferTxResult | null,
  effects: AfterCommitEffects,
  deps: OrderTableOpsDeps,
) {
  const businessId = input.actor.businessId;
  if (!moved) {
    const order = await deps.prisma.order.findFirst({
      where: { id: input.orderId, businessId, deletedAt: null },
      include: ORDER_TABLE_INCLUDE,
    });
    return { message: 'Order transferred', order };
  }
  // The floor events for both tables (ORD-2: queued by the table pack).
  await effects.run();
  deps.gateway.emitOrderUpdated(businessId, moved.updated);
  return { message: 'Order transferred', order: moved.updated };
}

/**
 * Move an open order to another table. LAN-02: a transfer a till captured
 * while the outlet hub was authority runs under the same lock, with its
 * `sync_commands` row in this transaction; a replay of a transfer already
 * in effect (the order is on that table) is a no-op.
 * The answer type stays inferred, as the method's always was: the OpenAPI
 * contract is generated from it.
 */
export async function transferOrder(
  input: TransferOrderInput,
  deps: OrderTableOpsDeps,
) {
  const effects = new AfterCommitEffects();
  const moved = await deps.withLockedOrder(
    input.actor.businessId,
    input.orderId,
    (tx: Tx, order: LockedOrder) =>
      transferInTx(tx, { input, order, effects }, deps),
    input.offline,
  );
  return finishTransfer(input, moved, effects, deps);
}
