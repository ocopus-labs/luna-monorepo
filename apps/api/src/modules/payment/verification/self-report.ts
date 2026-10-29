import type { BusinessId, PaymentId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Payment } from '@prisma/client';
import {
  clearUnarmedGatewayAttempts,
  closedSelfReportIdempotencyKey,
  roundMoney,
  selfReportIdempotencyKey,
} from 'src/lib/payments';
import {
  assertPayable,
  lockAndReadOrder,
  orderAuditTrail,
  settlementInvoiceNumber,
  writeOrderSettlement,
  type AuditTrailEntry,
  type OrderSettlement,
} from '../tenders';
import type {
  SelfReportDecision,
  Tx,
  VerificationDeps,
} from './verification.types';

/** A confirm's pinned version and the open report it acts on. */
interface PinnedReport {
  expectedAt: Date;
  report: Payment;
}

/** What a confirmed self-report left on the order. */
interface ConfirmedOutcome {
  payment: Payment | null;
  newBalance: number;
  newPaymentStatus: 'paid' | 'partial';
}

/** The settlement a confirmed self-report makes, and the report's money. */
interface ConfirmedSettlement extends OrderSettlement {
  current: Payment;
  amount: number;
}

/** `expectedUpdatedAt` as a timestamp (400 when it isn't one). */
export function parseExpectedUpdatedAt(expectedUpdatedAt: string): Date {
  const at = new Date(expectedUpdatedAt);
  if (Number.isNaN(at.getTime())) {
    throw new BadRequestException('expectedUpdatedAt must be a timestamp');
  }
  return at;
}

/** 409: the report changed under staff, or was already processed. */
function selfReportChanged(): ConflictException {
  return new ConflictException(
    'This payment changed or was already processed. Refresh and check it again.',
  );
}

/**
 * Load an open customer self-report for staff action. Only rows carrying the
 * self-report key are eligible — other pending rows (gateway attempts) are
 * not something staff can "confirm" by eye.
 */
async function findSelfReport(
  deps: VerificationDeps,
  businessId: BusinessId,
  paymentId: PaymentId,
): Promise<Payment> {
  const payment = await deps.prisma.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
  });
  if (
    !payment ||
    payment.idempotencyKey !== selfReportIdempotencyKey(payment.orderId)
  ) {
    throw new NotFoundException('Self-reported payment not found');
  }
  if (payment.status !== 'pending') {
    throw new BadRequestException(
      'Only pending self-reported payments can be confirmed or rejected',
    );
  }
  return payment;
}

/** The pinned version, then the open report (both checked before any tx). */
async function pinReport(
  deps: VerificationDeps,
  d: SelfReportDecision,
): Promise<PinnedReport> {
  const expectedAt = parseExpectedUpdatedAt(d.expectedUpdatedAt);
  const report = await findSelfReport(deps, d.businessId, d.paymentId);
  return { expectedAt, report };
}

/** The report's live key, at the version staff looked at, still pending. */
function pinnedReportWhere(d: SelfReportDecision, pin: PinnedReport) {
  return {
    id: d.paymentId,
    businessId: d.businessId,
    status: 'pending',
    idempotencyKey: selfReportIdempotencyKey(pin.report.orderId),
    updatedAt: pin.expectedAt,
  };
}

/**
 * Fresh read of the report under the order lock (customer edits change
 * the amount, and are pinned below by updatedAt), and the order's state
 * once its money counts.
 */
async function confirmedSettlement(
  tx: Tx,
  d: SelfReportDecision,
  pin: PinnedReport,
): Promise<ConfirmedSettlement> {
  const { businessId, paymentId } = d;
  const order = await lockAndReadOrder(tx, pin.report.orderId, businessId);
  const current = await tx.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
  });
  if (!current || current.status !== 'pending') {
    throw new ConflictException('Payment has already been processed');
  }
  const amount = Number(current.amount);
  const balanceDue = assertPayable(order, amount);
  const newBalance = roundMoney(balanceDue - amount);
  const newPaymentStatus = newBalance <= 0 ? 'paid' : 'partial';
  return { businessId, order, current, amount, newBalance, newPaymentStatus };
}

/** Pending → completed, only at the pinned version (else 409). */
async function flipToCompleted(
  tx: Tx,
  d: SelfReportDecision,
  pin: PinnedReport,
): Promise<void> {
  const flipped = await tx.payment.updateMany({
    where: pinnedReportWhere(d, pin),
    data: {
      status: 'completed',
      processedBy: d.staffId,
      processedAt: new Date(),
    },
  });
  if (flipped.count !== 1) throw selfReportChanged();
}

/** The order's audit trail with the confirmed payment appended. */
function confirmedAuditTrail(
  d: SelfReportDecision,
  s: ConfirmedSettlement,
  invoiceNumber: string | undefined,
): AuditTrailEntry[] {
  const auditTrail = orderAuditTrail(s.order);
  auditTrail.push({
    action: 'order.payment_received',
    performedBy: d.staffId,
    performedAt: new Date().toISOString(),
    details: {
      paymentNumber: s.current.paymentNumber,
      amount: s.amount,
      method: s.current.method,
      confirmedSelfReport: true,
      transactionReference: s.current.gatewayTransactionId,
      newPaymentStatus: s.newPaymentStatus,
      remainingBalance: s.newBalance,
      ...(invoiceNumber && { invoiceNumber }),
    },
  });
  return auditTrail;
}

/** The report's figures every self-report audit row carries. */
interface SelfReportAudit {
  action: 'payment.self_report_confirm' | 'payment.self_report_reject';
  report: Pick<Payment, 'paymentNumber' | 'method' | 'gatewayTransactionId'>;
  orderNumber: string;
  amount: number;
  /** The invoice number (confirm) or the reason (reject), when there is one. */
  extra: Record<string, unknown>;
}

async function writeSelfReportAudit(
  tx: Tx,
  d: SelfReportDecision,
  a: SelfReportAudit,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      businessId: d.businessId,
      userId: d.staffId,
      action: a.action,
      resource: 'payment',
      resourceId: d.paymentId,
      details: {
        paymentNumber: a.report.paymentNumber,
        orderNumber: a.orderNumber,
        amount: a.amount,
        method: a.report.method,
        transactionReference: a.report.gatewayTransactionId,
        ...a.extra,
      },
      ipAddress: d.context?.ipAddress,
      userAgent: d.context?.userAgent,
    },
  });
}

/**
 * A confirmed report that settles the bill: like a split or single payment
 * that settles it, the order's unarmed gateway attempts (a charge that
 * never ran) are cleared (CH-FX3; an armed one stays, see
 * `clearUnarmedGatewayAttempts`), and QA P2-8: the settling payment earns.
 */
async function closeSettledByReport(
  deps: VerificationDeps,
  tx: Tx,
  s: ConfirmedSettlement,
): Promise<void> {
  await clearUnarmedGatewayAttempts(tx, s.businessId, s.order.id);
  await deps.tx.earnOnSettlement(tx, s.businessId, s.order);
}

async function confirmSelfReportTx(
  deps: VerificationDeps,
  tx: Tx,
  d: SelfReportDecision,
  pin: PinnedReport,
): Promise<ConfirmedOutcome> {
  const s = await confirmedSettlement(tx, d, pin);
  await flipToCompleted(tx, d, pin);
  const invoiceNumber = await settlementInvoiceNumber(deps.tx, tx, s);
  const auditTrail = confirmedAuditTrail(d, s, invoiceNumber);
  await writeOrderSettlement(tx, s, auditTrail, invoiceNumber);
  if (s.newPaymentStatus === 'paid') await closeSettledByReport(deps, tx, s);
  await writeSelfReportAudit(tx, d, {
    action: 'payment.self_report_confirm',
    report: s.current,
    orderNumber: s.order.orderNumber,
    amount: s.amount,
    extra: { ...(invoiceNumber && { invoiceNumber }) },
  });
  const payment = await tx.payment.findFirst({
    where: { id: d.paymentId, businessId: d.businessId },
  });
  return {
    payment,
    newBalance: s.newBalance,
    newPaymentStatus: s.newPaymentStatus,
  };
}

/**
 * Staff confirmation of a customer's self-reported payment (order-tracking
 * page). A self-report never settles the order on its own; this does.
 *
 * `expectedUpdatedAt` pins the version of the report staff looked at: if the
 * customer edited it (new reference/amount) in the meantime, the conditional
 * flip matches nothing and staff get a 409 to re-check. Inside the
 * transaction the order row is locked and re-read, so a concurrent gateway
 * payment, staff payment or second confirm can't push money past the total.
 */
export async function confirmSelfReportedPayment(
  deps: VerificationDeps,
  d: SelfReportDecision,
) {
  const pin = await pinReport(deps, d);
  const outcome = await deps.prisma.$transaction((tx) =>
    confirmSelfReportTx(deps, tx, d, pin),
  );
  deps.notify(d.businessId, { orderId: pin.report.orderId }, 'self_report');
  return {
    message: 'Payment confirmed',
    payment: outcome.payment,
    orderPaymentStatus: outcome.newPaymentStatus,
    remainingBalance: outcome.newBalance,
  };
}

/** Pending → cancelled with its key closed, at the pinned version. */
async function cancelReport(
  tx: Tx,
  d: SelfReportDecision,
  pin: PinnedReport,
): Promise<void> {
  const { staffId, reason } = d;
  const rejected = await tx.payment.updateMany({
    where: pinnedReportWhere(d, pin),
    data: {
      status: 'cancelled',
      idempotencyKey: closedSelfReportIdempotencyKey(pin.report.orderId),
      processedBy: staffId,
      processedAt: new Date(),
      settlementInfo: {
        closedReason: 'rejected',
        rejectedBy: staffId,
        rejectedAt: new Date().toISOString(),
        ...(reason && { reason }),
      },
    },
  });
  if (rejected.count !== 1) throw selfReportChanged();
}

async function rejectSelfReportTx(
  tx: Tx,
  d: SelfReportDecision,
  pin: PinnedReport,
): Promise<Payment | null> {
  await cancelReport(tx, d, pin);
  const { report } = pin;
  await writeSelfReportAudit(tx, d, {
    action: 'payment.self_report_reject',
    report,
    orderNumber: report.orderNumber,
    amount: Number(report.amount),
    extra: { ...(d.reason && { reason: d.reason }) },
  });
  return tx.payment.findFirst({
    where: { id: d.paymentId, businessId: d.businessId },
  });
}

/**
 * Staff rejection of a customer's self-reported payment (no money arrived).
 * The row is kept for the record as `cancelled`, and its live key is freed so
 * the customer can report again. The order is not touched.
 */
export async function rejectSelfReportedPayment(
  deps: VerificationDeps,
  d: SelfReportDecision,
) {
  const pin = await pinReport(deps, d);
  const payment = await deps.prisma.$transaction((tx) =>
    rejectSelfReportTx(tx, d, pin),
  );
  deps.notify(d.businessId, { orderId: pin.report.orderId }, 'self_report');
  return { message: 'Payment rejected', payment };
}
