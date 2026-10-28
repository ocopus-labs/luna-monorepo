import type { Order, Payment } from '@prisma/client';
import type { SplitShare } from '@ocopus/domain';
import { markOrderSalesDays } from 'src/lib/reporting/rollup';
import {
  clearGatewayAttempts,
  invoicedAtStamp,
  supersedePendingSelfReport,
  supplyTimeStamp,
} from 'src/lib/payments';
import type { OnAccountOutcome } from 'src/lib/receivables';
import type {
  ApplyPaymentInput,
  PaymentTxDeps,
  StoredValueSpend,
  Tx,
} from './payment-tx.types';
import type { PaymentVerification } from './offline-tender';

/** A payment written on the locked order, before the order is updated. */
export interface WrittenPayment {
  input: ApplyPaymentInput;
  order: Order;
  payment: Payment;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
  /** False for offline money on an order already settled or cancelled. */
  touchOrder: boolean;
  split: SplitShare | null;
  verification: PaymentVerification;
  onAccount: OnAccountOutcome | null;
  storedValue: StoredValueSpend | null;
  creditBalanceAfter?: number;
}

/** This payment settles the order (and may touch it). */
function settles(w: WrittenPayment): boolean {
  return w.touchOrder && w.newPaymentStatus === 'paid';
}

/**
 * Invoice number when the order becomes fully paid (tax enabled), inside
 * the payment's transaction.
 */
async function invoiceNumberFor(
  deps: PaymentTxDeps,
  tx: Tx,
  w: WrittenPayment,
): Promise<string | undefined> {
  return settles(w)
    ? await deps.assignInvoiceNumber(tx, w.input.businessId, w.order)
    : undefined;
}

/** The order's audit trail with this payment appended (built in place). */
function auditTrailWith(
  w: WrittenPayment,
  invoiceNumber: string | undefined,
): Array<Record<string, unknown>> {
  const { dto, staffId, paymentNumber } = w.input;
  const trail =
    (w.order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
  trail.push({
    action: 'order.payment_received',
    performedBy: staffId || 'rider',
    performedAt: new Date().toISOString(),
    details: {
      paymentNumber,
      amount: dto.amount,
      method: dto.method,
      newPaymentStatus: w.newPaymentStatus,
      remainingBalance: w.newBalance,
      ...(invoiceNumber && { invoiceNumber }),
      ...(w.split && {
        split: {
          mode: w.split.mode,
          part: w.split.part,
          parts: w.split.parts,
        },
      }),
    },
  });
  return trail;
}

/**
 * Single atomic order update (balance + status + audit trail). An offline
 * cash payment on an order already settled or cancelled leaves its state
 * alone (the excess is flagged for a refund). OFF-05a: an order invoiced
 * now whose money a device took offline earlier keeps that capture as its
 * time of supply (tax period).
 */
async function updateOrder(
  tx: Tx,
  w: WrittenPayment,
  invoiceNumber: string | undefined,
  auditTrail: Array<Record<string, unknown>>,
): Promise<void> {
  const { businessId, dto } = w.input;
  const invoiced = w.touchOrder
    ? invoicedAtStamp(w.newPaymentStatus, w.order)
    : {};
  const supplied = await supplyTimeStamp(
    tx,
    { id: dto.orderId, businessId },
    invoiced,
  );
  await tx.order.updateMany({
    where: { id: dto.orderId, businessId },
    data: w.touchOrder
      ? {
          balanceDue: w.newBalance,
          paymentStatus: w.newPaymentStatus,
          auditTrail: auditTrail as unknown as object[],
          ...(invoiceNumber && { invoiceNumber }),
          ...invoiced,
          ...supplied,
          // RX-31: the bill's due date on account (first tender only).
          ...(w.onAccount?.dueDate && { dueDate: w.onAccount.dueDate }),
        }
      : { auditTrail: auditTrail as unknown as object[] },
  });
}

/**
 * A paid order can't also have an open "I paid" self-report, or an unarmed
 * gateway attempt left from a charge that never ran. ORD-3: an instant
 * sale's order is new, so there is nothing to clear. QA P2-8: the settling
 * payment earns the loyalty points.
 */
async function closeSettledOrder(
  deps: PaymentTxDeps,
  tx: Tx,
  w: WrittenPayment,
): Promise<void> {
  const { businessId, dto } = w.input;
  if (w.input.embedded !== true) {
    await supersedePendingSelfReport(tx, businessId, dto.orderId);
    await clearGatewayAttempts(tx, businessId, dto.orderId);
  }
  await deps.earnOnSettlement(tx, businessId, w.order);
}

/** QA-5: how a rider's collection reached the payment (audit). */
function riderAuditPart(w: WrittenPayment) {
  const rider = w.input.context?.riderCollection;
  if (!rider) return {};
  return {
    via: 'rider_link',
    deliveryId: rider.deliveryId,
    driverId: rider.driverId,
    ...(w.verification && { verification: w.verification }),
  };
}

/** What the payment spent: credit, stored value, the account (ids only). */
function spendAuditPart(w: WrittenPayment) {
  const { dto } = w.input;
  return {
    ...(dto.returnCreditId && {
      returnCreditId: dto.returnCreditId,
      creditBalanceAfter: w.creditBalanceAfter,
    }),
    // RX-48: ids and the balance left only.
    ...(w.storedValue && { storedValue: w.storedValue }),
    // RX-31: ids only (the customer, never their details).
    ...(w.onAccount && {
      onAccount: true,
      customerId: w.order.customerId,
    }),
  };
}

async function writePaymentAudit(
  tx: Tx,
  w: WrittenPayment,
  invoiceNumber: string | undefined,
): Promise<void> {
  const { businessId, staffId, dto, paymentNumber, change, tip, context } =
    w.input;
  await tx.auditLog.create({
    data: {
      businessId,
      userId: staffId || null,
      action: 'payment.create',
      resource: 'payment',
      resourceId: w.payment.id,
      details: {
        paymentNumber,
        orderNumber: w.order.orderNumber,
        amount: dto.amount,
        method: dto.method,
        change,
        ...riderAuditPart(w),
        ...(tip > 0 && { tipAmount: tip }),
        ...(invoiceNumber && { invoiceNumber }),
        ...spendAuditPart(w),
      },
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
    },
  });
}

/**
 * The shared epilogue of every tender, in the payment's transaction:
 * invoice the order when this payment settles it, update the order once,
 * mark the rollup, close the settled order (self-report, gateway attempts,
 * loyalty) and write the audit row. The invoice number assigned, if any.
 */
export async function settleOrderForPayment(
  deps: PaymentTxDeps,
  tx: Tx,
  w: WrittenPayment,
): Promise<string | undefined> {
  const invoiceNumber = await invoiceNumberFor(deps, tx, w);
  const auditTrail = auditTrailWith(w, invoiceNumber);
  await updateOrder(tx, w, invoiceNumber, auditTrail);
  // The rollup (BE-ANA-10): this bill may have been invoiced now. Same
  // transaction, one statement (perf PR 2): a staff payment that fails
  // here is refused and retried; nothing was captured by a gateway.
  await markOrderSalesDays(
    tx,
    w.input.businessId,
    [w.input.dto.orderId],
    new Date(),
    {
      savepoint: false,
    },
  );
  if (settles(w)) await closeSettledOrder(deps, tx, w);
  await writePaymentAudit(tx, w, invoiceNumber);
  return invoiceNumber;
}
