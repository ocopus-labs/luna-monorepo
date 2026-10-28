import { ServiceUnavailableException } from '@nestjs/common';
import type { Refund } from '@prisma/client';
import { isIdempotencyConflict } from '../tenders';
import { completeGatewayRefund } from './finish-gateway-refund';
import { assertRefundable, restockColumn } from './refund-amounts';
import {
  claimRefundLease,
  findRefundByClientKey,
  lockPaymentForRefund,
  pendingRefundTotal,
  refundLeaseFromNow,
} from './refund-locks';
import { refundInProgress } from './refund-rules';
import type { GatewayRefundRequest, RefundDeps, Tx } from './refund.types';
import { replayRefund } from './replay-refund';

/** The gateway's client must be wired, or nothing is refunded. */
function assertGatewayWired(deps: RefundDeps, req: GatewayRefundRequest) {
  const client = req.gateway === 'razorpay' ? deps.razorpay : deps.stripe;
  if (!client) {
    throw new ServiceUnavailableException(
      `${req.gateway} refunds are not available right now. Nothing was refunded.`,
    );
  }
}

/**
 * A refund on this payment that was sent but never confirmed (unknown
 * gateway outcome, or a crash before we recorded it) is finished first,
 * with its original key — and only once its lease has run out, so the
 * request that owns it (or one still waiting on the gateway) can't be
 * raced. Never start a second one alongside it.
 */
async function finishEarlierRefund(
  deps: RefundDeps,
  req: GatewayRefundRequest,
  pending: Refund,
) {
  if (!(await claimRefundLease(deps.prisma, req.businessId, pending.id))) {
    throw refundInProgress();
  }
  const resumed = await completeGatewayRefund(deps, {
    businessId: req.businessId,
    refund: pending,
    gateway: req.gateway,
    staffId: req.staffId,
    context: req.context,
    resume: true,
  });
  return {
    ...resumed,
    resumedPendingRefund: true,
    refundAmount: Number(pending.amount),
    message: `A previous refund of ${Number(pending.amount)} on this payment had not been confirmed; it is now complete. Submit again if a further refund is needed.`,
  };
}

/** Refuse a bad restock before anything goes to the gateway. */
async function planRestock(
  deps: RefundDeps,
  tx: Tx,
  req: GatewayRefundRequest,
): Promise<void> {
  const restock = req.dto.restock;
  if (!restock?.length) return;
  if (!deps.restock) {
    throw new ServiceUnavailableException(
      'Stock returns are not available right now. Nothing was refunded.',
    );
  }
  await deps.restock.plan(tx, req.businessId, req.orderId, restock);
}

/** The pending `refunds` row a gateway refund reserves. */
function pendingRefundRow(req: GatewayRefundRequest, idempotencyKey: string) {
  const { dto } = req;
  return {
    paymentId: req.paymentId,
    businessId: req.businessId,
    amount: dto.amount,
    reason: dto.reason ?? '',
    method: dto.refundMethod,
    refundedBy: req.staffId,
    status: 'pending',
    gateway: req.gateway,
    idempotencyKey,
    clientKey: req.clientKey.key,
    clientKeyHash: req.clientKey.hash,
    ...restockColumn(dto.restock),
    // This request holds the lease while it calls the gateway.
    resumeLeaseUntil: refundLeaseFromNow(),
  };
}

/**
 * Step 1: reserve — a `pending` row with a deterministic idempotency key
 * (`refund:<paymentId>:<attempt>`), committed under the locks. Failed
 * attempts keep their row, so a retry after a refusal gets a fresh key
 * (Stripe caches the refusal under the old one).
 */
async function reserveGatewayRefundTx(
  deps: RefundDeps,
  tx: Tx,
  req: GatewayRefundRequest,
): Promise<Refund> {
  const { businessId, paymentId } = req;
  const payment = await lockPaymentForRefund(tx, req);
  const pendingAmount = await pendingRefundTotal(tx, req);
  if (pendingAmount > 0) throw refundInProgress();
  assertRefundable(payment, 0, req.dto.amount);
  await planRestock(deps, tx, req);
  const attempts = await tx.refund.count({
    where: { paymentId, businessId },
  });
  const idempotencyKey = `refund:${paymentId}:${attempts + 1}`;
  const row = await tx.refund.create({
    data: pendingRefundRow(req, idempotencyKey),
  });
  await tx.auditLog.create({
    data: {
      businessId,
      userId: req.staffId,
      action: 'payment.refund_requested',
      resource: 'payment',
      resourceId: paymentId,
      details: {
        paymentNumber: payment.paymentNumber,
        refundAmount: req.dto.amount,
        gateway: req.gateway,
        idempotencyKey,
      },
      ipAddress: req.context?.ipAddress,
      userAgent: req.context?.userAgent,
    },
  });
  return row;
}

/**
 * The reserve failed. Our own client key racing a concurrent send: answer
 * from its row; a key clash with no row to answer from is in progress.
 */
async function answerReserveClash(
  deps: RefundDeps,
  req: GatewayRefundRequest,
  error: unknown,
) {
  if (!isIdempotencyConflict(error)) throw error;
  const raced = await findRefundByClientKey(
    deps.prisma,
    req.businessId,
    req.clientKey.key,
  );
  if (!raced) throw refundInProgress();
  return replayRefund(deps, {
    businessId: req.businessId,
    prior: raced,
    paymentId: req.paymentId,
    fingerprint: req.clientKey.hash,
    staffId: req.staffId,
    context: req.context,
  });
}

/**
 * Razorpay / Stripe payments are refunded through the gateway (ORD-05):
 * reserve a pending row under the locks, call the gateway outside any
 * transaction with its key, then finalise (`completeGatewayRefund`).
 */
export async function processGatewayRefund(
  deps: RefundDeps,
  req: GatewayRefundRequest,
) {
  assertGatewayWired(deps, req);
  const pending = await deps.prisma.refund.findFirst({
    where: {
      paymentId: req.paymentId,
      businessId: req.businessId,
      status: 'pending',
    },
  });
  if (pending) return finishEarlierRefund(deps, req, pending);

  let reserved: Refund;
  try {
    reserved = await deps.prisma.$transaction((tx) =>
      reserveGatewayRefundTx(deps, tx, req),
    );
  } catch (error) {
    return answerReserveClash(deps, req, error);
  }
  const result = await completeGatewayRefund(deps, {
    businessId: req.businessId,
    refund: reserved,
    gateway: req.gateway,
    staffId: req.staffId,
    context: req.context,
    resume: false,
  });
  return { ...result, refundAmount: req.dto.amount };
}
