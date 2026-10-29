import type { BusinessId, OrderId, PaymentId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import { ON_ACCOUNT_TENDER } from '@ocopus/domain';
import { lockOrderForPayment, roundMoney } from 'src/lib/payments';
import { lockCustomerForCredit } from 'src/lib/receivables';
import type { RefundDb, Tx } from './refund.types';

/**
 * Lease on a pending gateway refund. The request that reserves a refund holds
 * it while it calls the gateway; after an unknown outcome it is renewed for
 * the whole wait window. Only once it lapses may a staff retry or the
 * reconciler claim the row and resume it.
 */
export const REFUND_LEASE_MS = 10 * 60 * 1000;

/** A fresh lease on a pending refund, from now. */
export function refundLeaseFromNow(): Date {
  return new Date(Date.now() + REFUND_LEASE_MS);
}

/** The payment a refund targets, on its order (both ids from the caller). */
export interface RefundTarget {
  businessId: BusinessId;
  paymentId: PaymentId;
  orderId: OrderId;
}

function paymentNotFound(): NotFoundException {
  return new NotFoundException('Payment not found');
}

/** The order's row lock, then the payment's (same order as every writer). */
async function lockRows(tx: Tx, target: RefundTarget): Promise<void> {
  const { businessId, paymentId, orderId } = target;
  // Lock the order: its balance is derived from every payment on it, so a
  // concurrent createPayment / refund on a sibling payment must wait.
  const orderLocked = await lockOrderForPayment(tx, orderId, businessId);
  if (!orderLocked) throw paymentNotFound();

  const lockedRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "payments" WHERE "id" = $1 AND "business_id" = $2 AND "deleted_at" IS NULL FOR UPDATE`,
    paymentId,
    businessId,
  );
  if (!lockedRows || lockedRows.length === 0) throw paymentNotFound();
}

/**
 * Take the order lock, then the payment lock (same order as every payment
 * writer), and re-read the payment with its order inside the transaction.
 */
export async function lockPaymentForRefund(tx: Tx, target: RefundTarget) {
  const { businessId, paymentId, orderId } = target;
  await lockRows(tx, target);
  const payment = await tx.payment.findFirst({
    where: { id: paymentId, businessId, deletedAt: null },
    include: { order: true },
  });
  if (!payment || payment.orderId !== orderId) throw paymentNotFound();
  // RX-31: a refund onto the account changes what the bill owes: it waits
  // for (and holds off) the customer's receipts, so an allocation never
  // reads a stale outstanding.
  if (payment.method === ON_ACCOUNT_TENDER && payment.order.customerId) {
    await lockCustomerForCredit(tx, businessId, payment.order.customerId);
  }
  return payment;
}

/** The payment and its order, as `lockPaymentForRefund` re-read them. */
export type LockedRefundPayment = Awaited<
  ReturnType<typeof lockPaymentForRefund>
>;

/** Σ of the payment's gateway refunds whose outcome is still unknown. */
export async function pendingRefundTotal(
  tx: Tx,
  ref: { businessId: BusinessId; paymentId: PaymentId },
): Promise<number> {
  const pending = await tx.refund.findMany({
    where: {
      paymentId: ref.paymentId,
      businessId: ref.businessId,
      status: 'pending',
    },
    select: { amount: true },
  });
  return roundMoney(pending.reduce((s, r) => s + Number(r.amount), 0));
}

/**
 * Take the lease on a pending gateway refund: a conditional update that only
 * succeeds when nobody holds it (never set, or expired). Exactly one request
 * or reconciler run wins and may call the gateway for that row.
 */
export async function claimRefundLease(
  prisma: RefundDb,
  businessId: BusinessId,
  refundId: string,
): Promise<boolean> {
  const now = new Date();
  const claimed = await prisma.refund.updateMany({
    where: {
      id: refundId,
      businessId,
      status: 'pending',
      OR: [{ resumeLeaseUntil: null }, { resumeLeaseUntil: { lt: now } }],
    },
    data: {
      resumeLeaseUntil: new Date(now.getTime() + REFUND_LEASE_MS),
    },
  });
  return claimed.count === 1;
}

/** The refund a client idempotency key already wrote, if any. */
export function findRefundByClientKey(
  prisma: RefundDb,
  businessId: BusinessId,
  clientKey: string,
) {
  return prisma.refund.findUnique({
    where: {
      businessId_clientKey: { businessId, clientKey },
    },
  });
}
