import type { OrderId } from '@ocopus/domain';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Order } from '@prisma/client';
import {
  recomputeOrderPaymentState,
  refundedOn,
  roundMoney,
} from 'src/lib/payments';
import type { UpiVerificationResultDto } from '../dto';
import { lockAndReadOrder } from '../tenders';
import { UNVERIFIED_UPI } from './upi-to-verify';
import type { Tx, UpiDecision, VerificationDeps } from './verification.types';

/** The order's money state a decision leaves behind. */
interface UpiDecisionState {
  orderId: OrderId;
  balanceDue: number;
  paymentStatus: string;
}

/** The decided payment, as read under the lock. */
interface DecidedPayment {
  orderId: OrderId;
  amount: unknown;
}

/** 409: another manager decided first (or it was never an unverified UPI). */
export function upiNotPending(): ConflictException {
  return new ConflictException({
    code: 'UPI_VERIFICATION_NOT_PENDING',
    message:
      'This UPI payment was already checked by someone else. Refresh the list.',
  });
}

/** `unverified` → `to`, only if still unverified (else 409). */
async function moveVerification(
  tx: Tx,
  d: UpiDecision,
  to: 'verified' | 'disputed',
): Promise<void> {
  const moved = await tx.payment.updateMany({
    where: {
      id: d.paymentId,
      businessId: d.businessId,
      method: 'upi',
      verification: 'unverified',
    },
    data: { verification: to },
  });
  if (moved.count === 0) throw upiNotPending();
}

/** The order's `upi_unverified` flag is raised and not yet reviewed. */
function upiFlagOpen(order: Order): boolean {
  const flagged = order.offlineFlags ?? [];
  const reviewed = order.offlineReviewedFlags ?? [];
  return (
    flagged.includes('upi_unverified') && !reviewed.includes('upi_unverified')
  );
}

/**
 * When no other unverified UPI is left on the order, its `upi_unverified`
 * review flag is acknowledged with this one.
 */
async function acknowledgeUpiFlag(
  tx: Tx,
  d: UpiDecision,
  order: Order,
): Promise<void> {
  const stillOpen = await tx.payment.count({
    where: { businessId: d.businessId, orderId: order.id, ...UNVERIFIED_UPI },
  });
  if (stillOpen !== 0 || !upiFlagOpen(order)) return;
  const reviewed = order.offlineReviewedFlags ?? [];
  await tx.order.updateMany({
    where: { id: order.id, businessId: d.businessId },
    data: {
      offlineReviewedFlags: [...reviewed, 'upi_unverified'],
      offlineReviewedAt: new Date(),
      offlineReviewedBy: d.userId,
    },
  });
}

async function writeVerifiedAudit(
  tx: Tx,
  d: UpiDecision,
  payment: DecidedPayment,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      businessId: d.businessId,
      userId: d.userId,
      action: 'payment.upi_verified',
      resource: 'payment',
      resourceId: d.paymentId,
      details: {
        orderId: payment.orderId,
        amount: Number(payment.amount),
      },
    },
  });
}

async function confirmUpiTx(tx: Tx, d: UpiDecision): Promise<UpiDecisionState> {
  const payment = await tx.payment.findFirst({
    where: { id: d.paymentId, businessId: d.businessId, deletedAt: null },
    select: { id: true, orderId: true, amount: true, verification: true },
  });
  if (!payment) throw new NotFoundException('Payment not found');
  const order = await lockAndReadOrder(tx, payment.orderId, d.businessId);
  await moveVerification(tx, d, 'verified');
  await acknowledgeUpiFlag(tx, d, order);
  await writeVerifiedAudit(tx, d, payment);
  return {
    orderId: order.id,
    balanceDue: roundMoney(Number(order.balanceDue) || 0),
    paymentStatus: order.paymentStatus,
  };
}

/** The order's flags with `upi_disputed` added (sorted, once). */
function disputedFlags(order: Order): string[] {
  return [...new Set([...(order.offlineFlags ?? []), 'upi_disputed'])].sort();
}

/** The order's audit trail with the dispute appended (no note on it). */
function disputedAuditTrail(
  order: Order,
  d: UpiDecision,
  payment: DecidedPayment,
): Array<Record<string, unknown>> {
  const auditTrail =
    (order.auditTrail as unknown as Array<Record<string, unknown>>) || [];
  // The note stays in the manager-only audit log, not on the order.
  auditTrail.push({
    action: 'order.upi_disputed',
    performedBy: d.userId,
    performedAt: new Date().toISOString(),
    details: { paymentId: d.paymentId, amount: Number(payment.amount) },
  });
  return auditTrail;
}

async function writeDisputedAudit(
  tx: Tx,
  d: UpiDecision,
  payment: DecidedPayment,
  state: UpiDecisionState,
): Promise<void> {
  const note = d.note?.trim();
  await tx.auditLog.create({
    data: {
      businessId: d.businessId,
      userId: d.userId,
      action: 'payment.upi_disputed',
      resource: 'payment',
      resourceId: d.paymentId,
      details: {
        orderId: state.orderId,
        amount: Number(payment.amount),
        balanceDue: state.balanceDue,
        ...(note && { note }),
      },
    },
  });
}

/** The decided payment (live, of this business), or 404. */
async function decidedPayment(tx: Tx, d: UpiDecision) {
  const payment = await tx.payment.findFirst({
    where: { id: d.paymentId, businessId: d.businessId, deletedAt: null },
    select: { id: true, orderId: true, amount: true, refunds: true },
  });
  if (!payment) throw new NotFoundException('Payment not found');
  return payment;
}

/**
 * The payment re-read under the order's lock (every refund takes it first),
 * so a refund that committed while we waited is seen. Money already
 * refunded from it was real: confirm it instead (409).
 */
async function disputablePayment(tx: Tx, d: UpiDecision) {
  const payment = await decidedPayment(tx, d);
  if (refundedOn(payment as never) > 0.005) throw upiNotPending();
  return payment;
}

async function disputeUpiTx(tx: Tx, d: UpiDecision): Promise<UpiDecisionState> {
  const { orderId } = await decidedPayment(tx, d);
  const order = await lockAndReadOrder(tx, orderId, d.businessId);
  // CH-FX3: the refunded check runs under the lock, not before it.
  const payment = await disputablePayment(tx, d);
  await moveVerification(tx, d, 'disputed');
  const flags = disputedFlags(order);
  const auditTrail = disputedAuditTrail(order, d, payment);
  const state = await recomputeOrderPaymentState(
    tx,
    {
      id: order.id,
      businessId: d.businessId,
      pricing: order.pricing,
      invoicedAt: order.invoicedAt,
    },
    () => ({
      offlineFlags: flags,
      auditTrail,
    }),
  );
  const result = {
    orderId: order.id,
    balanceDue: state.balanceDue,
    paymentStatus: state.paymentStatus,
  };
  await writeDisputedAudit(tx, d, payment, result);
  return result;
}

/** A decision's transaction body: the order's state it leaves. */
type UpiDecisionTx = (tx: Tx, d: UpiDecision) => Promise<UpiDecisionState>;

/** Run a decision, then tell open order screens about the payment. */
async function decideUpi(
  deps: VerificationDeps,
  d: UpiDecision,
  verification: 'verified' | 'disputed',
  body: UpiDecisionTx,
): Promise<UpiVerificationResultDto> {
  const result = await deps.prisma.$transaction((tx) => body(tx, d));
  deps.notify(
    d.businessId,
    { orderId: result.orderId, paymentId: d.paymentId },
    'payment',
  );
  return { paymentId: d.paymentId, verification, ...result };
}

/**
 * The UPI arrived: `unverified` → `verified`, audited. When no other
 * unverified UPI is left on the order, its `upi_unverified` review flag is
 * acknowledged with it. 409 `UPI_VERIFICATION_NOT_PENDING` when another
 * manager decided first (or it was never an unverified UPI payment).
 */
export function confirmUpiPayment(
  deps: VerificationDeps,
  d: UpiDecision,
): Promise<UpiVerificationResultDto> {
  return decideUpi(deps, d, 'verified', confirmUpiTx);
}

/**
 * The UPI never arrived: `unverified` → `disputed`. The payment stops
 * counting toward the order, so its balance is due again (a receivable,
 * `paymentStatus: partial`) and the order is flagged `upi_disputed` for
 * the review queue. The tax invoice stands: GST has no bad-debt relief
 * and a credit note can't be issued for non-payment (§18.2a item 5).
 */
export function disputeUpiPayment(
  deps: VerificationDeps,
  d: UpiDecision,
): Promise<UpiVerificationResultDto> {
  return decideUpi(deps, d, 'disputed', disputeUpiTx);
}
