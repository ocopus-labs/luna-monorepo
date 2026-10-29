import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Refund } from '@prisma/client';
import { assertSameRequest, idempotencyKeyReused } from 'src/lib/common';
import { completeGatewayRefund } from './finish-gateway-refund';
import { claimRefundLease } from './refund-locks';
import { refundInProgress } from './refund-rules';
import type { GatewayName, RefundDeps, RefundReplay } from './refund.types';

/** A refund the gateway already refused: the same 422 again. */
function alreadyRefused(prior: Refund): UnprocessableEntityException {
  const why = prior.failureReason ? `: ${prior.failureReason}` : '';
  return new UnprocessableEntityException({
    code: 'GATEWAY_REFUND_FAILED',
    message: `This refund was already refused${why}. Nothing was refunded.`,
  });
}

/** Pending (gateway outcome unknown): finish it with its own gateway key. */
async function resumeReplayed(deps: RefundDeps, r: RefundReplay) {
  if (!(await claimRefundLease(deps.prisma, r.businessId, r.prior.id))) {
    throw refundInProgress();
  }
  const resumed = await completeGatewayRefund(deps, {
    businessId: r.businessId,
    refund: r.prior,
    gateway: r.prior.gateway as GatewayName,
    staffId: r.staffId,
    context: r.context,
    resume: true,
  });
  return { ...resumed, idempotentReplay: true };
}

/** The gateway fields a completed gateway refund's replay carries. */
function gatewayFields(prior: Refund) {
  return {
    ...(prior.gateway && {
      gateway: prior.gateway as GatewayName,
      ...(prior.gatewayRefundId && {
        gatewayRefundId: prior.gatewayRefundId,
      }),
    }),
  };
}

/**
 * Completed: the current payment and order state. CH-FX3: a payment voided
 * since is not answered from (404, like every other read of it).
 */
async function replayCompleted(deps: RefundDeps, r: RefundReplay) {
  const { businessId, prior } = r;
  const payment = await deps.prisma.payment.findFirst({
    where: { id: r.paymentId, businessId, deletedAt: null },
  });
  if (!payment) throw new NotFoundException('Payment not found');
  const order = await deps.prisma.order.findFirst({
    where: { id: payment.orderId, businessId },
    select: { paymentStatus: true, balanceDue: true },
  });
  return {
    message: 'Refund processed successfully',
    payment,
    refundAmount: Number(prior.amount),
    ...(order && {
      orderPaymentStatus: order.paymentStatus,
      balanceDue: Number(order.balanceDue),
    }),
    ...gatewayFields(prior),
    idempotentReplay: true,
  };
}

/**
 * Answer a retried refund request from the refund its key already wrote:
 * completed: the current payment and order state; failed: the same 422;
 * pending (gateway outcome unknown): finish it with its own gateway key if
 * the lease is free, else REFUND_IN_PROGRESS. Nothing is refunded twice.
 */
export async function replayRefund(deps: RefundDeps, r: RefundReplay) {
  if (r.prior.paymentId !== r.paymentId) throw idempotencyKeyReused();
  assertSameRequest(r.prior.clientKeyHash, r.fingerprint);
  if (r.prior.status === 'failed') throw alreadyRefused(r.prior);
  if (r.prior.status === 'pending') return resumeReplayed(deps, r);
  return replayCompleted(deps, r);
}
