import type { OrderId } from '@ocopus/domain';
import {
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  GatewayCredentialsMissingException,
  gatewayErrorMessage,
  isDefinitiveGatewayRejection,
} from 'src/lib/payments';
import type { RefundEntry } from '../interfaces';
import {
  applyRefund,
  creditNoteColumns,
  type AppliedRefund,
} from './apply-refund';
import { restockOf } from './refund-amounts';
import {
  REFUND_LEASE_MS,
  lockPaymentForRefund,
  refundLeaseFromNow,
} from './refund-locks';
import { postRestock } from './refund-side-effects';
import type { GatewayRefundJob, RefundDeps, Tx } from './refund.types';
import {
  sendGatewayRefund,
  type GatewayRefundResult,
} from './send-gateway-refund';

/** The gateway's name as staff read it. */
function labelOf(job: GatewayRefundJob): string {
  return job.gateway === 'razorpay' ? 'Razorpay' : 'Stripe';
}

/** The refund row and amount as the logs name them. */
function rowLabel(job: GatewayRefundJob): string {
  return `${job.refund.idempotencyKey} (${Number(job.refund.amount)})`;
}

/** Only touches the row while it is still pending. */
const pendingRow = (job: GatewayRefundJob) => ({
  id: job.refund.id,
  businessId: job.businessId,
  status: 'pending',
});

/**
 * Keys removed while a refund was in flight: we can no longer ask the
 * gateway whether it happened, so this is NOT a refusal. The row stays
 * pending (outcome unknown) and a persisted alert is raised.
 */
async function alertUnverifiable(
  deps: RefundDeps,
  job: GatewayRefundJob,
): Promise<void> {
  const { refund } = job;
  deps.logger.error(
    `GATEWAY REFUND UNVERIFIABLE: ${labelOf(job)} credentials missing while resuming refund ${rowLabel(job)} on payment ${refund.paymentId}`,
  );
  await deps.prisma.auditLog
    .create({
      data: {
        businessId: job.businessId,
        userId: null,
        action: 'payment.refund_unverifiable',
        resource: 'refund',
        resourceId: refund.id,
        details: {
          gateway: job.gateway,
          paymentId: refund.paymentId,
          amount: Number(refund.amount),
          idempotencyKey: refund.idempotencyKey,
          reason: 'credentials_missing',
        },
      },
    })
    .catch(() => undefined);
}

/** A definitive refusal: the row fails, nothing is applied, 422. */
async function refuseGatewayRefund(
  deps: RefundDeps,
  job: GatewayRefundJob,
  error: unknown,
): Promise<never> {
  const reason = gatewayErrorMessage(error);
  await deps.prisma.refund.updateMany({
    where: pendingRow(job),
    data: {
      status: 'failed',
      failureReason: reason.slice(0, 500),
      resumeLeaseUntil: null,
    },
  });
  deps.logger.warn(
    `${labelOf(job)} refused refund ${rowLabel(job)}: ${reason}`,
  );
  throw new UnprocessableEntityException({
    code: 'GATEWAY_REFUND_FAILED',
    message: `${labelOf(job)} refused the refund: ${reason}. Nothing was refunded.`,
  });
}

/**
 * Outcome unknown: keep the row pending and hold it for the whole wait
 * window — nobody (staff retry or reconciler) touches it before then.
 */
async function holdUnconfirmed(
  deps: RefundDeps,
  job: GatewayRefundJob,
  error: unknown,
): Promise<never> {
  const label = labelOf(job);
  await deps.prisma.refund.updateMany({
    where: pendingRow(job),
    data: {
      failureReason: 'unconfirmed',
      resumeLeaseUntil: refundLeaseFromNow(),
    },
  });
  deps.logger.error(
    `GATEWAY REFUND UNCONFIRMED: ${label} refund ${rowLabel(job)} on payment ${job.refund.paymentId}: ${gatewayErrorMessage(error)}`,
  );
  throw new ServiceUnavailableException({
    code: 'GATEWAY_REFUND_PENDING',
    message: `We couldn't confirm the refund with ${label} yet, so nothing has been recorded here. We'll check with ${label} and finish it automatically within about ${Math.round(REFUND_LEASE_MS / 60000)} minutes. Please don't refund this payment another way in the meantime.`,
  });
}

/** The gateway call failed: alert, refuse or hold, and always throw. */
async function failedSend(
  deps: RefundDeps,
  job: GatewayRefundJob,
  error: unknown,
): Promise<never> {
  const credentialsGone =
    job.resume && error instanceof GatewayCredentialsMissingException;
  if (credentialsGone) await alertUnverifiable(deps, job);
  if (!credentialsGone && isDefinitiveGatewayRejection(error)) {
    return refuseGatewayRefund(deps, job, error);
  }
  return holdUnconfirmed(deps, job, error);
}

/** The gateway reported the refund itself as failed: 422, nothing applied. */
async function reportedFailed(
  deps: RefundDeps,
  job: GatewayRefundJob,
  gatewayRefund: GatewayRefundResult,
): Promise<never> {
  await deps.prisma.refund.updateMany({
    where: pendingRow(job),
    data: {
      status: 'failed',
      gatewayRefundId: gatewayRefund.id,
      failureReason: 'gateway reported failed',
      resumeLeaseUntil: null,
    },
  });
  throw new UnprocessableEntityException({
    code: 'GATEWAY_REFUND_FAILED',
    message: `${labelOf(job)} reported the refund as failed. Nothing was refunded.`,
  });
}

/** The refund's entry on its payment, once the gateway confirmed it. */
function confirmedEntry(
  job: GatewayRefundJob,
  gatewayRefund: GatewayRefundResult,
  completedAt: Date,
): RefundEntry {
  const { refund } = job;
  return {
    id: refund.id,
    amount: Number(refund.amount),
    reason: refund.reason || undefined,
    refundedBy: refund.refundedBy,
    refundedAt: completedAt.toISOString(),
    method: refund.method as RefundEntry['method'],
    gateway: job.gateway,
    gatewayRefundId: gatewayRefund.id,
  };
}

/** A confirmed gateway refund to record, on the payment's order. */
interface ConfirmedRefund {
  job: GatewayRefundJob;
  gatewayRefund: GatewayRefundResult;
  orderId: OrderId;
}

/**
 * Step 3, in one transaction under the locks: the row's single
 * pending → completed flip, then the refund applied (credit note, stock,
 * points and coupon). Someone else finalised it first: nothing more.
 */
async function finaliseGatewayRefundTx(
  deps: RefundDeps,
  tx: Tx,
  c: ConfirmedRefund,
) {
  const { job, gatewayRefund } = c;
  const { businessId, refund } = job;
  const locked = await lockPaymentForRefund(tx, {
    businessId,
    paymentId: refund.paymentId,
    orderId: c.orderId,
  });
  // One instant for the row, the payment's entry and the credit note's FY.
  const completedAt = new Date();
  const flipped = await tx.refund.updateMany({
    where: pendingRow(job),
    data: {
      status: 'completed',
      gatewayRefundId: gatewayRefund.id,
      failureReason: null,
      resumeLeaseUntil: null,
      refundedAt: completedAt,
    },
  });
  if (flipped.count !== 1) {
    return { updated: locked, state: null, alreadyFinalised: true };
  }
  const applied = await applyRefund(tx, {
    businessId,
    payment: locked,
    entry: confirmedEntry(job, gatewayRefund, completedAt),
    staffId: job.staffId,
    context: job.context,
    auditDetails: {
      gateway: job.gateway,
      gatewayRefundId: gatewayRefund.id,
      gatewayRefundStatus: gatewayRefund.status,
    },
  });
  await tx.refund.updateMany({
    where: { id: refund.id, businessId },
    data: {
      creditNoteAmount: applied.creditNoteAmount,
      ...creditNoteColumns(applied.creditNote),
    },
  });
  // The stock this refund returns, now that the money has gone back.
  const stockStates = await postRestock(deps.restock, tx, {
    businessId,
    orderId: c.orderId,
    orderNumber: locked.orderNumber,
    refundId: refund.id,
    requests: restockOf(refund.restock),
    performedById: refund.refundedBy,
    // The money has gone back: stock never vetoes recording it.
    lenient: true,
  });
  // Points and coupon, same transaction (BE-CUS-21).
  await deps.settlePromotions(tx, {
    businessId,
    order: locked.order,
    orderPaymentStatus: applied.state.paymentStatus,
    lenient: true,
  });
  return { ...applied, alreadyFinalised: false, stockStates };
}

/** Step 2: the gateway call; any failure is recorded and thrown. */
async function sendForJob(
  deps: RefundDeps,
  job: GatewayRefundJob,
  charge: { gatewayPaymentId: string | null; currency: string },
): Promise<GatewayRefundResult> {
  try {
    return await sendGatewayRefund(deps, {
      businessId: job.businessId,
      gateway: job.gateway,
      charge,
      refund: job.refund,
      resume: job.resume,
    });
  } catch (error) {
    return failedSend(deps, job, error);
  }
}

/**
 * CH-FX3: the refund's payment is gone (voided) or never had a gateway
 * charge, so the gateway is not called and the row can never finish: it
 * fails (`resumeLeaseUntil` cleared, so the reconciler stops picking it
 * up) and a persisted alert asks staff to check the gateway — on a resume
 * the money may already have gone back.
 */
async function stopUnfinishable(
  deps: RefundDeps,
  job: GatewayRefundJob,
): Promise<never> {
  const { refund } = job;
  await deps.prisma.refund.updateMany({
    where: pendingRow(job),
    data: {
      status: 'failed',
      failureReason: 'payment voided or not refundable through the gateway',
      resumeLeaseUntil: null,
    },
  });
  deps.logger.error(
    `GATEWAY REFUND STOPPED: payment ${refund.paymentId} of refund ${rowLabel(job)} is voided or has no ${labelOf(job)} charge; check ${labelOf(job)}`,
  );
  await deps.prisma.auditLog
    .create({
      data: {
        businessId: job.businessId,
        userId: null,
        action: 'payment.refund_unverifiable',
        resource: 'refund',
        resourceId: refund.id,
        details: {
          gateway: job.gateway,
          paymentId: refund.paymentId,
          amount: Number(refund.amount),
          idempotencyKey: refund.idempotencyKey,
          reason: 'payment_voided',
          resumed: job.resume,
        },
      },
    })
    .catch(() => undefined);
  throw new NotFoundException('Payment not found');
}

/**
 * The charge a refund row goes back against (it must carry a gateway id).
 * CH-FX3: read like the lock reads it (soft-deleted rows excluded), so a
 * voided payment never reaches the gateway.
 */
async function chargeOf(deps: RefundDeps, job: GatewayRefundJob) {
  const payment = await deps.prisma.payment.findFirst({
    where: {
      id: job.refund.paymentId,
      businessId: job.businessId,
      deletedAt: null,
    },
    select: { gatewayPaymentId: true, orderId: true, currency: true },
  });
  if (!payment?.gatewayPaymentId) return stopUnfinishable(deps, job);
  return payment;
}

type FinalisedRefund = Awaited<ReturnType<typeof finaliseGatewayRefundTx>>;

/** The answer to a finished gateway refund. */
function gatewayRefundResponse(c: ConfirmedRefund, outcome: FinalisedRefund) {
  const { job, gatewayRefund } = c;
  const state = outcome.state as AppliedRefund['state'] | null;
  return {
    message: 'Refund processed successfully',
    payment: outcome.updated,
    refundAmount: Number(job.refund.amount),
    gateway: job.gateway,
    gatewayRefundId: gatewayRefund.id,
    gatewayRefundStatus: gatewayRefund.status,
    ...(state && {
      orderPaymentStatus: state.paymentStatus,
      balanceDue: state.balanceDue,
    }),
  };
}

/** Steps 2 + 3 of a gateway refund: call the gateway, then finalise. */
async function finishGatewayRefund(deps: RefundDeps, job: GatewayRefundJob) {
  const payment = await chargeOf(deps, job);
  const gatewayRefund = await sendForJob(deps, job, payment);
  if (gatewayRefund.status === 'failed') {
    await reportedFailed(deps, job, gatewayRefund);
  }
  const confirmed = { job, gatewayRefund, orderId: payment.orderId };
  const outcome = await deps.prisma.$transaction((tx) =>
    finaliseGatewayRefundTx(deps, tx, confirmed),
  );
  if ('stockStates' in outcome && outcome.stockStates?.length) {
    deps.restock?.emit(job.businessId, outcome.stockStates);
  }
  return gatewayRefundResponse(confirmed, outcome);
}

/**
 * Steps 2 + 3 of a gateway refund: call the gateway, then finalise. The
 * caller holds the row's lease. On a resume, the gateway is always asked
 * for an existing refund with this key first. Every branch (completed,
 * refused, outcome unknown) changes what the order's refunds read shows,
 * so the order is announced whichever way it ends (BE-ORD-03).
 */
export async function completeGatewayRefund(
  deps: RefundDeps,
  job: GatewayRefundJob,
) {
  try {
    return await finishGatewayRefund(deps, job);
  } finally {
    deps.notifyRefund(job.businessId, { paymentId: job.refund.paymentId });
  }
}
