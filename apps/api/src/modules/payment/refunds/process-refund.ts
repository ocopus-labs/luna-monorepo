import type { OrderId } from '@ocopus/domain';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ProcessRefundDto } from '../dto';
import { processGatewayRefund } from './gateway-refund';
import { processLocalRefund } from './local-refund';
import { normaliseRefundAmount, refundFingerprint } from './refund-amounts';
import { findRefundByClientKey } from './refund-locks';
import {
  assertRefundMethod,
  assertReturnCreditRefund,
  assertStoredValueRefund,
  gatewayFor,
  isCashRefundOfNonCash,
} from './refund-rules';
import type { RefundDeps, RefundRequest } from './refund.types';
import { replayRefund } from './replay-refund';

/** The payment fields read before the transaction to route a refund. */
interface RefundTargetRow {
  orderId: OrderId;
  method: string;
  gateway: string | null;
  gatewayType: string | null;
  gatewayPaymentId: string | null;
  verification: string | null;
}

/**
 * orderId never changes, so it is safe to read before the transaction; we
 * need it to take the ORDER lock first (same lock order as every payment
 * writer: order, then payment).
 */
async function findRefundTarget(
  deps: RefundDeps,
  req: RefundRequest,
): Promise<RefundTargetRow> {
  const target = await deps.prisma.payment.findFirst({
    where: { id: req.paymentId, businessId: req.businessId, deletedAt: null },
    select: {
      orderId: true,
      method: true,
      gateway: true,
      gatewayType: true,
      gatewayPaymentId: true,
      verification: true,
    },
  });
  if (!target) throw new NotFoundException('Payment not found');
  return target;
}

/**
 * The refund's method against how the payment was made. Returns whether it
 * is card / UPI money handed back in cash (QA P2-13): allowed (refunds are
 * MANAGER+), with a reason on record, and the response warns.
 */
function assertRefundAllowed(
  target: RefundTargetRow,
  dto: ProcessRefundDto,
): boolean {
  // OFF-06: a UPI payment marked not received took no money to give back.
  if (target.verification === 'disputed') {
    throw new ConflictException({
      code: 'REFUND_NOT_ALLOWED',
      message:
        'This UPI payment was marked not received, so there is nothing to refund.',
    });
  }
  const methods = {
    paymentMethod: target.method,
    refundMethod: dto.refundMethod,
  };
  assertRefundMethod(methods);
  // ORD-5: a `return_credit` payment goes back onto its credit only.
  assertReturnCreditRefund(methods);
  // RX-48: store credit and vouchers go back where they came from.
  assertStoredValueRefund(methods);
  const cashForNonCash = isCashRefundOfNonCash(methods);
  if (cashForNonCash && !dto.reason?.trim()) {
    throw new BadRequestException({
      code: 'REFUND_CASH_REASON_REQUIRED',
      message:
        'This payment was not made in cash. Give a reason to refund it in cash.',
      details: { paidBy: target.method },
    });
  }
  return cashForNonCash;
}

/**
 * Refund a payment (`PaymentService.processRefund`): the amount re-derived
 * by the server (ORD-4 / R13), the method checked against the payment, an
 * idempotent retry (BE-ORD-06) answered from the refund its key already
 * wrote, then a gateway refund (`processGatewayRefund`) or a local one
 * (`processLocalRefund`).
 */
export async function processRefund(deps: RefundDeps, request: RefundRequest) {
  const req: RefundRequest = {
    ...request,
    dto: {
      ...request.dto,
      amount: normaliseRefundAmount(request.dto.amount),
    },
  };
  const { businessId, paymentId, dto } = req;
  const target = await findRefundTarget(deps, req);
  const cashForNonCash = assertRefundAllowed(target, dto);

  const clientKey = {
    key: dto.idempotencyKey,
    hash: refundFingerprint(paymentId, dto),
  };
  const prior = await findRefundByClientKey(
    deps.prisma,
    businessId,
    clientKey.key,
  );
  if (prior) {
    return replayRefund(deps, {
      businessId,
      prior,
      paymentId,
      fingerprint: clientKey.hash,
      staffId: req.staffId,
      context: req.context,
    });
  }

  const gateway = gatewayFor(target, dto.refundMethod);
  if (gateway) {
    return processGatewayRefund(deps, {
      ...req,
      orderId: target.orderId,
      gateway,
      clientKey,
    });
  }
  return processLocalRefund(deps, {
    ...req,
    orderId: target.orderId,
    paidBy: target.method,
    cashForNonCash,
    clientKey,
  });
}
