// CH-6: the order-creation transaction: the order and every side-effect
// row, in the statement order the method always had. Any failure rolls the
// whole order back.
import { ConflictException } from '@nestjs/common';
import { ESTIMATE_OPEN_STATUSES } from '@ocopus/domain';
import { consumeOrderQuota } from 'src/lib/billing';
import { markOrderSalesDays } from 'src/lib/reporting';
import { consumeManagerApproval } from 'src/modules/manager-approval';
import type { OrderCreatedInTxContext } from 'src/lib/orders/order-lifecycle';
import type {
  CreatedOrder,
  CreateOrderDeps,
  CreateOrderTxParams,
  Tx,
} from '../interfaces/order-create.interface';
import { appOrderFacts } from './app-facts';
import { insertOrder, writeItemRows } from './create-persist';

/** One step of the transaction: the order is written. */
interface TxStep {
  tx: Tx;
  deps: CreateOrderDeps;
  p: CreateOrderTxParams;
  created: CreatedOrder;
}

/**
 * AG-02: "Paid to Swiggy". The app collected from its customer and settles
 * with the restaurant in its payout, so this is a receivable, never cash:
 * no drawer entry, and staff can't record this method.
 */
async function recordAppPayment({ tx, deps, p, created }: TxStep) {
  if (!p.app || !(p.pricing.total > 0)) return;
  await deps.recordAppPaymentTx(tx, {
    businessId: p.businessId,
    order: created,
    app: p.app,
    amount: p.pricing.total,
    pricing: p.pricing,
    staffId: p.staffId,
  });
}

/**
 * ORD-2: the packs' part of the order, in this transaction, so it commits
 * or rolls back with the order: a dine-in order takes its table
 * (BE-POS-02), a delivery order gets its one pending delivery row with the
 * fee charged (BE-DLV-01, BE-14). Events wait for the commit.
 */
function afterCreateContextOf({ p, created }: TxStep): OrderCreatedInTxContext {
  return {
    businessId: p.businessId,
    order: {
      id: created.id,
      orderNumber: p.orderNumber,
      orderType: p.dto.orderType,
      tableId: created.tableId,
    },
    staffId: p.staffId,
    staffName: p.staffName,
    create: p.lifecycle,
    app: !!p.app,
    customerInfo: p.dto.customerInfo,
    deliveryLocation: p.dto.deliveryLocation,
    pricing: {
      deliveryFee: p.pricing.deliveryFee,
      deliveryFeeTax: p.pricing.deliveryFeeTax,
    },
    delivery: p.deliveryZone,
    estimatedCompletionTime: p.estimatedCompletionTime,
    request: p.context,
    afterCommit: p.effects.add,
  };
}

/**
 * The manager approval is used here, once: a rolled-back order leaves it
 * unused, and a second order can't reuse it (BE-POS-03).
 */
async function consumeApproval({ tx, p, created }: TxStep) {
  if (!p.managerApprovalToken || !p.approvalDiscount) return;
  await consumeManagerApproval(tx, {
    businessId: p.businessId,
    token: p.managerApprovalToken,
    // CH-6b: the cashier the token was issued to; no staff user means no
    // cashier, which no approval matches (never an empty-string id).
    requestedByUserId: p.staffId ?? null,
    discount: p.approvalDiscount,
    // The order's own priced discount (BE-NAT-01 cap); RX-20: the bill's
    // line + order discounts when it has line discounts.
    discountAmount: p.approvalAmount ?? Number(p.pricing.discountAmount),
    orderId: created.id,
  });
}

/**
 * Coupon use and points, in this transaction (BE-CUS-01/27): a refused
 * coupon or a balance that moved rolls the whole order back.
 */
async function redeemCoupon({ tx, deps, p, created }: TxStep) {
  if (!p.coupon) return;
  await deps.coupons().recordRedemption(tx, {
    couponId: p.coupon.terms.couponId,
    businessId: p.businessId,
    customerId: p.dto.customerId ?? null,
    orderId: created.id,
    discountAmount: p.pricing.discountAmount,
    channel: 'pos',
    audience: 'staff',
  });
}

const pointsValueMoved = (spent: number, p: CreateOrderTxParams) =>
  Math.abs(spent - Number(p.pricing.loyaltyRedemption?.value ?? 0)) > 0.005;

async function redeemPoints({ tx, deps, p, created }: TxStep) {
  const customerId = p.dto.customerId;
  if (!p.redemption || !customerId) return;
  const spent = await deps.loyalty.redeemForOrderTx(tx, {
    businessId: p.businessId,
    orderId: created.id,
    orderNumber: p.orderNumber,
    customerId,
    points: p.redemption.points,
    discountedSubtotal: p.redemption.discountedSubtotal,
    seq: 1,
    userId: p.staffId,
  });
  if (pointsValueMoved(spent.value, p)) {
    throw new ConflictException({
      code: 'ORDER_CHANGED',
      message: 'The points value changed. Check the bill and try again.',
    });
  }
}

/** The audit row, and the outbox row for guaranteed event delivery. */
async function writeCreateAudit({ tx, p, created }: TxStep) {
  await tx.auditLog.create({
    data: {
      businessId: p.businessId,
      userId: p.staffId || null,
      action: 'order.create',
      resource: 'order',
      resourceId: created.id,
      details: {
        orderNumber: p.orderNumber,
        orderType: p.dto.orderType,
        itemCount: p.orderItems.length,
        total: p.pricing.total,
        ...appOrderFacts(p.app),
      } as object,
      ipAddress: p.context?.ipAddress,
      userAgent: p.context?.userAgent,
    },
  });
  await tx.outboxEvent.create({
    data: {
      type: 'order.created',
      payload: {
        businessId: p.businessId,
        orderId: created.id,
        orderNumber: p.orderNumber,
        total: p.pricing.total,
        customerId: p.dto.customerId || null,
      },
    },
  });
}

/**
 * Commission, inside the transaction with the order it was earned on. A
 * rolled-back order must not leave a payout line behind, and the reverse
 * (an order that commits without its commission) would be discovered on
 * payday rather than here.
 */
async function writeCommissions({ tx, p, created }: TxStep) {
  if (p.earnings.length === 0) return;
  await tx.staffCommission.createMany({
    data: p.earnings.map((earning) => ({
      businessId: p.businessId,
      businessUserId: earning.businessUserId,
      orderId: created.id,
      appointmentId: p.options?.appointmentId ?? null,
      menuItemId: earning.menuItemId,
      ...(earning.orderLineId && { orderLineId: earning.orderLineId }),
      itemName: earning.itemName,
      basisAmount: earning.basisAmount,
      rateType: earning.rateType,
      rateValue: earning.rateValue,
      amount: earning.amount,
      currency: p.currency,
      source: earning.source,
      // The order's own placed time, so a pay period buckets on when the
      // work happened rather than on when a row got written.
      earnedAt: created.createdAt,
    })),
  });
}

/**
 * Stock (BE-INV-07): the committed lines take their recipes, in this
 * transaction, so a rolled-back order never moved stock. A business that
 * doesn't take sales from stock has nothing to do for a new order (its
 * fresh lines carry no snapshot to reverse).
 */
async function consumeStock({ tx, deps, p, created }: TxStep) {
  if (!p.stock || p.inventory?.consumes === false) return;
  p.stock.states = await deps.reconcileStock(tx, {
    businessId: p.businessId,
    orderId: created.id,
    staffId: p.staffId,
    knownFlags: p.inventory,
    knownMenuItems: p.stockMenuItems,
  });
}

/**
 * ORD-3: the instant sale, in this transaction: its tenders (cash into the
 * drawer, the invoice number with the one that settles the bill), then the
 * close.
 */
async function settleInstantSale({
  tx,
  deps,
  p,
  created,
}: TxStep): Promise<CreatedOrder> {
  if (!p.settle) return created;
  const settled = await deps.settleInstantSaleTx(tx, {
    businessId: p.businessId,
    staffId: p.staffId,
    order: created,
    settle: p.settle,
    total: p.pricing.total,
    context: p.context,
    offline: p.offline,
    afterCommit: p.effects.add,
  });
  if (p.sale) {
    p.sale.tenders = settled.tenders;
    p.sale.completed = settled.completed;
  }
  return settled.order;
}

/**
 * Claim the appointment, last, inside the same transaction. `orderId: null`
 * in the WHERE is the lock: a second checkout of the same appointment
 * blocks on this row until the first commits, then matches nothing and
 * unwinds everything above it. `businessId` is in there too because an id
 * from another service is still an id from outside this tenant until a
 * query says otherwise.
 */
async function claimAppointment({ tx, p, created }: TxStep) {
  const appointmentId = p.options?.appointmentId;
  if (!appointmentId) return;
  const claimed = await tx.appointment.updateMany({
    where: { id: appointmentId, businessId: p.businessId, orderId: null },
    data: { orderId: created.id },
  });
  if (claimed.count !== 1) {
    throw new ConflictException(
      'This appointment has already been checked out.',
    );
  }
}

/** RX-70: the order must cost what the manager confirmed, to the paisa. */
function assertConfirmedTotal(confirmed: number | undefined, total: number) {
  if (confirmed === undefined) return;
  if (Math.round(confirmed * 100) === Math.round(total * 100)) return;
  throw new ConflictException({
    code: 'ESTIMATE_REPRICED',
    message:
      'Prices changed since you checked. Look at the new total and confirm again.',
    details: { total: total.toFixed(2) },
  });
}

/**
 * RX-70: claim the estimate this order is converted from, in the same
 * transaction. The WHERE is the lock, as the appointment's: an open,
 * unconverted estimate of this business only; a second conversion blocks
 * on the row, then matches nothing and unwinds its own order. Nothing else
 * of the estimate is written here (no stock, tax or books: the order does
 * those the normal way).
 */
async function claimEstimate({ tx, p, created }: TxStep) {
  const estimateId = p.options?.estimateId;
  if (!estimateId) return;
  const confirmed = p.options?.estimateClaim;
  assertConfirmedTotal(confirmed?.total, p.pricing.total);
  const claimed = await tx.estimate.updateMany({
    where: {
      id: estimateId,
      businessId: p.businessId,
      convertedOrderId: null,
      status: { in: [...ESTIMATE_OPEN_STATUSES] },
      ...(confirmed && { updatedAt: confirmed.updatedAt }),
    },
    data: {
      status: 'converted',
      convertedOrderId: created.id,
      convertedAt: new Date(),
      convertedBy: p.staffId ?? null,
    },
  });
  if (claimed.count !== 1) {
    throw new ConflictException({
      code: 'ESTIMATE_ALREADY_CONVERTED',
      message:
        'This estimate was converted or changed meanwhile. Reload it and try again.',
    });
  }
}

/** OFF-03a: a sale a till made offline past the plan's bills happened. */
const quotaOptionsOf = (p: CreateOrderTxParams) => ({
  ...(p.offline && !p.offline.online && { allowOver: true }),
  hint: p.quotaHint ?? null,
  ...(p.timezone !== undefined && { timezone: p.timezone }),
});

/**
 * Count it against the plan, last in the transaction (BE-PA-08/20): the
 * limit is checked and the usage row incremented atomically, and a
 * rolled-back order un-counts itself. A sale a till made offline past the
 * plan's monthly bills is counted and flagged, never refused; the offline
 * command is recorded with its effect, or not at all.
 */
async function countOrder({ tx, p, created }: TxStep) {
  const quota = await consumeOrderQuota(tx, p.businessId, quotaOptionsOf(p));
  if (quota?.over && p.offline) p.offline.flags.add('plan_limit_exceeded');
  if (p.offline) await p.offline.commit(tx, { orderId: created.id });
}

async function createInTx(
  tx: Tx,
  deps: CreateOrderDeps,
  p: CreateOrderTxParams,
): Promise<CreatedOrder> {
  const created = await insertOrder(tx, p);
  const step: TxStep = { tx, deps, p, created };
  await recordAppPayment(step);
  // The rollup (BE-ANA-10): a new order moves its day's count, and a
  // zero-total one is invoiced as it is placed. One statement (perf PR 2):
  // a failure fails this create, which the till retries.
  await markOrderSalesDays(tx, p.businessId, [created.id], new Date(), {
    savepoint: false,
  });
  await writeItemRows(tx, p, created.id);
  await deps.lifecycle.afterCreateInTx(tx, afterCreateContextOf(step));
  await consumeApproval(step);
  await redeemCoupon(step);
  await redeemPoints(step);
  await writeCreateAudit(step);
  await writeCommissions(step);
  await consumeStock(step);
  const result = await settleInstantSale(step);
  await claimAppointment(step);
  await claimEstimate(step);
  await countOrder(step);
  return result;
}

/** The order-creation transaction: the order and every side-effect row. */
export function createOrderTx(
  deps: CreateOrderDeps,
  p: CreateOrderTxParams,
): Promise<CreatedOrder> {
  return deps.prisma.$transaction((tx) => createInTx(tx, deps, p));
}
