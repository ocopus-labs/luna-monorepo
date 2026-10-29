// CH-10: an instant sale settled in its create transaction (OrderService.
// settleInstantSaleTx, unchanged), as steps: the offline write-off, the
// tenders, then the close of an order now paid in full.
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { closesOnSettle } from '@ocopus/domain';
import type { Order } from '@prisma/client';
import { roundMoney } from 'src/lib/payments';
import type {
  InstantSalePayments,
  InstantSaleTenders,
} from 'src/lib/orders/instant-sale';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderLifecycleHooks } from '../order-lifecycle-hooks';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderTimestamps,
} from '../interfaces';
import type { InstantSaleSettleTx } from '../interfaces/order-create.interface';
import type { Tx } from '../interfaces/order-status.interface';

/** What settling needs from OrderService, bound per call. */
export interface InstantSettleDeps {
  payments(): InstantSalePayments;
  lifecycle: Pick<OrderLifecycleHooks, 'onSettle'>;
  applyOfflinePriceAdjustmentTx(
    tx: Tx,
    businessId: BusinessId,
    orderId: OrderId,
    staffId: UserId,
    wanted: number,
    offline: OfflineContext,
  ): Promise<number>;
}

/** What `settleInstantSaleTx` answers. */
export interface InstantSettleResult<T> {
  order: T;
  tenders: InstantSaleTenders;
  completed: boolean;
}

/** The order row as read back after the tenders. */
type SettledRow = Order;

/** The completed order's new items, timestamps and audit trail. */
interface CompletedFields {
  now: Date;
  items: OrderItem[];
  timestamps: OrderTimestamps;
  auditTrail: OrderAuditEntry[];
}

function tenderedTotal(p: InstantSaleSettleTx): number {
  return roundMoney(p.settle.payments.reduce((sum, t) => sum + t.amount, 0));
}

/** Offline, a bill re-priced up since capture (OFF-06 §4.1). */
function repricedShort(offline: OfflineContext, gap: number): boolean {
  if (offline.online || !offline.flags.has('repriced')) return false;
  return gap > 0.005;
}

/**
 * Money already taken offline: a bill re-priced up since capture is first
 * written off up to the re-price, never charged to the guest.
 */
async function writeOffRepriceGap(
  tx: Tx,
  p: InstantSaleSettleTx,
  deps: InstantSettleDeps,
): Promise<void> {
  const { offline } = p;
  const tendered = tenderedTotal(p);
  if (!offline || !repricedShort(offline, p.total - tendered)) return;
  await deps.applyOfflinePriceAdjustmentTx(
    tx,
    p.businessId,
    p.order.id,
    p.staffId ?? '',
    roundMoney(p.total - tendered),
    offline,
  );
}

/** Each tender through the payment body (`recordInstantSaleTx`). */
function recordTenders(
  tx: Tx,
  p: InstantSaleSettleTx,
  deps: InstantSettleDeps,
): Promise<InstantSaleTenders> {
  if (p.settle.payments.length === 0) {
    return Promise.resolve({ outcomes: [], change: 0 });
  }
  return deps.payments().recordInstantSaleTx(tx, {
    businessId: p.businessId,
    staffId: p.staffId ?? '',
    orderId: p.order.id,
    settle: p.settle,
    context: {
      ipAddress: p.context?.ipAddress,
      userAgent: p.context?.userAgent,
      actorRole: p.context?.actorRole,
    },
    offline: p.offline,
  });
}

function completedFields(
  current: SettledRow,
  staffId: UserId | null,
): CompletedFields {
  const now = new Date();
  const at = now.toISOString();
  const items = (current.items as unknown as OrderItem[]).map((item) =>
    item.status === 'ready' ? { ...item, status: 'served' as const } : item,
  );
  const timestamps = {
    ...((current.timestamps ?? {}) as unknown as OrderTimestamps),
    completedAt: at,
  };
  const auditTrail: OrderAuditEntry[] = [
    ...((current.auditTrail ?? []) as unknown as OrderAuditEntry[]),
    {
      action: 'order.status_completed',
      performedBy: staffId || 'system',
      performedAt: at,
      details: { previousStatus: current.status, trigger: 'instant_sale' },
    },
  ];
  return { now, items, timestamps, auditTrail };
}

/** The completion write, conditional on the status read (409 when it moved). */
async function writeCompleted(
  tx: Tx,
  p: InstantSaleSettleTx,
  current: SettledRow,
  fields: CompletedFields,
): Promise<void> {
  const written = await tx.order.updateMany({
    where: { id: p.order.id, businessId: p.businessId, status: current.status },
    data: {
      status: 'completed',
      items: fields.items as unknown as object[],
      timestamps: fields.timestamps as unknown as object,
      auditTrail: fields.auditTrail as unknown as object[],
      actualCompletionTime: fields.now,
    },
  });
  if (written.count !== 1) {
    throw new ConflictException(
      'This order was changed by someone else. Refresh and try again.',
    );
  }
}

/**
 * The audit row and the packs' close (a table the order somehow held
 * frees; a counter sale with no table: nothing).
 */
async function recordCompleted(
  tx: Tx,
  p: InstantSaleSettleTx,
  current: SettledRow,
  deps: InstantSettleDeps,
): Promise<void> {
  const { businessId, staffId } = p;
  await tx.auditLog.create({
    data: {
      businessId,
      userId: staffId || null,
      action: 'order.completed',
      resource: 'order',
      resourceId: p.order.id,
      details: {
        orderNumber: current.orderNumber,
        trigger: 'instant_sale',
      } as object,
      ipAddress: p.context?.ipAddress,
      userAgent: p.context?.userAgent,
    },
  });
  await deps.lifecycle.onSettle(tx, {
    businessId,
    order: {
      id: p.order.id,
      orderSource: current.orderSource,
      tableId: current.tableId,
    },
    status: 'completed',
    trigger: 'status',
    recalledBefore: false,
    afterCommit: p.afterCommit,
  });
}

async function readCurrent(
  tx: Tx,
  p: InstantSaleSettleTx,
): Promise<SettledRow> {
  const current = await tx.order.findFirst({
    where: { id: p.order.id, businessId: p.businessId },
  });
  if (!current) throw new NotFoundException('Order not found');
  return current;
}

function paidInFull(current: SettledRow): boolean {
  return closesOnSettle({
    status: current.status,
    balanceDue: Number(current.balanceDue),
    orderType: current.orderType,
  });
}

/**
 * ORD-3: settle a new order in its create transaction. Offline (money
 * already taken), a bill re-priced up since capture is first written off
 * up to the re-price (OFF-06 4.1), never charged to the guest. Then each
 * tender goes through the payment body (`PaymentService.recordInstantSaleTx`),
 * and an order now paid in full closes (`closesOnSettle`, direct flow): its
 * ready lines served, `completedAt` and `actualCompletionTime`, the audit
 * row and the packs' `onSettle`. An offline sale left short (a re-price
 * that could not be written off) stays open and part paid for review.
 */
export async function settleInstantSale<T extends InstantSaleSettleTx['order']>(
  tx: Tx,
  p: InstantSaleSettleTx & { order: T },
  deps: InstantSettleDeps,
): Promise<InstantSettleResult<T>> {
  await writeOffRepriceGap(tx, p, deps);
  const tenders = await recordTenders(tx, p, deps);
  const current = await readCurrent(tx, p);
  const table = p.order.table;
  if (!paidInFull(current)) {
    return {
      order: { ...p.order, ...current, table } as T,
      tenders,
      completed: false,
    };
  }
  const fields = completedFields(current, p.staffId);
  await writeCompleted(tx, p, current, fields);
  await recordCompleted(tx, p, current, deps);
  return {
    order: {
      ...p.order,
      ...current,
      status: 'completed',
      items: fields.items as unknown as typeof current.items,
      timestamps: fields.timestamps as unknown as typeof current.timestamps,
      auditTrail: fields.auditTrail as unknown as typeof current.auditTrail,
      actualCompletionTime: fields.now,
      table,
    } as T,
    tenders,
    completed: true,
  };
}
