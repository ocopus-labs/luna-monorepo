import type { OrderId } from '@ocopus/domain';
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { GIFT_VOUCHER_TENDER, STORE_CREDIT_TENDER } from '@ocopus/domain';
import { isIdempotencyConflict } from '../tenders';
import type { CatalogStockStateChange } from 'src/lib/events/inventory.events';
import {
  RETURN_CREDIT_TENDER,
  restoreReturnCreditTx,
} from 'src/lib/orders/return-credit';
import {
  creditRefundToWalletTx,
  restoreVoucherTx,
  restoreWalletTx,
} from 'src/lib/stored-value';
import type { RefundEntry } from '../interfaces';
import {
  applyRefund,
  creditNoteColumns,
  type AppliedRefund,
} from './apply-refund';
import { assertRefundable, restockColumn } from './refund-amounts';
import {
  findRefundByClientKey,
  lockPaymentForRefund,
  type LockedRefundPayment,
} from './refund-locks';
import { cashForNonCashWarning } from './refund-rules';
import { postRestock } from './refund-side-effects';
import type {
  RefundClientKey,
  RefundDeps,
  RefundRequest,
  Tx,
} from './refund.types';
import { replayRefund } from './replay-refund';

/** A refund recorded here (cash, other, a payment no gateway holds). */
export interface LocalRefundRequest extends RefundRequest {
  orderId: OrderId;
  /** How the payment was made. */
  paidBy: string;
  /** QA P2-13: card / UPI money handed back in cash. */
  cashForNonCash: boolean;
  clientKey: RefundClientKey;
}

type LocalRefundOutcome = AppliedRefund & {
  drawerRecorded?: boolean;
  stockStates?: CatalogStockStateChange[];
};

/**
 * D4 / BE-FIN-09: while a gateway refund on this payment is pending (its
 * outcome unknown), no other refund may be made on it, cash included: if
 * the gateway does complete, the customer would be refunded twice.
 */
async function assertNoPendingRefund(
  tx: Tx,
  req: LocalRefundRequest,
): Promise<void> {
  const pendingRefunds = await tx.refund.count({
    where: {
      paymentId: req.paymentId,
      businessId: req.businessId,
      status: 'pending',
    },
  });
  if (pendingRefunds > 0) {
    throw new ConflictException({
      code: 'REFUND_IN_PROGRESS',
      message:
        "A gateway refund on this payment is still pending. Don't refund it another way; check again once it completes or fails.",
    });
  }
}

/** The completed `refunds` row of a local refund. */
function localRefundRow(
  req: LocalRefundRequest,
  entry: RefundEntry,
  applied: AppliedRefund,
) {
  const { dto } = req;
  return {
    id: entry.id,
    paymentId: req.paymentId,
    businessId: req.businessId,
    amount: dto.amount,
    reason: dto.reason ?? '',
    method: dto.refundMethod,
    refundedBy: req.staffId,
    status: 'completed',
    // The credit note's date: the same instant its FY was read from.
    refundedAt: new Date(entry.refundedAt),
    creditNoteAmount: applied.creditNoteAmount,
    ...creditNoteColumns(applied.creditNote),
    clientKey: req.clientKey.key,
    clientKeyHash: req.clientKey.hash,
    ...restockColumn(dto.restock),
  };
}

/**
 * RX-48: back onto the wallet or voucher it was spent from, or (a voucher
 * that can't take it back: closed or expired) the bill's customer's wallet.
 */
async function restoreStoredValue(
  tx: Tx,
  req: LocalRefundRequest,
  payment: LocatedPayment,
): Promise<void> {
  const method = payment.payment.method;
  const back = {
    businessId: req.businessId,
    paymentId: req.paymentId,
    refundId: payment.refundId,
    orderId: payment.payment.orderId,
    amount: req.dto.amount,
    staffId: req.staffId,
  };
  if (method === STORE_CREDIT_TENDER) {
    await restoreWalletTx(tx, back);
  } else if (
    method === GIFT_VOUCHER_TENDER &&
    (req.dto.refundMethod as string) === STORE_CREDIT_TENDER
  ) {
    await creditRefundToWalletTx(tx, {
      businessId: back.businessId,
      customerId: payment.payment.order.customerId,
      paymentId: back.paymentId,
      refundId: back.refundId,
      orderId: back.orderId,
      amount: back.amount,
      currency: payment.payment.order.currency,
      staffId: back.staffId,
    });
  } else if (method === GIFT_VOUCHER_TENDER) {
    await restoreVoucherTx(tx, back);
  }
}

/** The locked payment and the id of the refund being written on it. */
interface LocatedPayment {
  payment: LockedRefundPayment;
  refundId: string;
}

/** The refund as recorded: its entry carries the refund's own instant. */
interface RecordedRefund extends LocatedPayment {
  applied: AppliedRefund;
  /** ISO instant of the refund (row, payment entry, credit note, drawer). */
  refundedAt: string;
}

/**
 * Money handed back in cash leaves the drawer — keyed on how it was
 * refunded, not how it was paid (ORD-21) — in the same transaction.
 * BE-FIN-24: say when there was no drawer to take it from.
 */
async function cashOutOfDrawer(
  deps: RefundDeps,
  tx: Tx,
  req: LocalRefundRequest,
  located: RecordedRefund,
): Promise<boolean | undefined> {
  if (req.dto.refundMethod !== 'cash') return undefined;
  const { payment } = located;
  return deps.cashDrawer.recordTransaction(
    req.businessId,
    {
      id: located.refundId,
      type: 'refund',
      amount: Number(req.dto.amount),
      orderId: payment.orderId,
      orderNumber: payment.orderNumber,
      paymentId: payment.id,
      description: `Cash refund for order ${payment.orderNumber}`,
      performedBy: req.staffId,
      // CH-FX3: the refund's own instant, as returns do.
      performedAt: located.refundedAt,
    },
    tx,
  );
}

/** The refund's side effects after it is recorded, in its transaction. */
async function localRefundEffects(
  deps: RefundDeps,
  tx: Tx,
  req: LocalRefundRequest,
  located: RecordedRefund,
): Promise<LocalRefundOutcome> {
  const { payment, refundId, applied } = located;
  // ORD-5: back onto the credit it was spent from, same transaction.
  if (payment.method === RETURN_CREDIT_TENDER) {
    await restoreReturnCreditTx(tx, {
      businessId: req.businessId,
      paymentId: req.paymentId,
      amount: req.dto.amount,
    });
  }
  await restoreStoredValue(tx, req, located);
  // Return to stock in the same transaction (BE-INV-19).
  const stockStates = await postRestock(deps.restock, tx, {
    businessId: req.businessId,
    orderId: payment.orderId,
    orderNumber: payment.orderNumber,
    refundId,
    requests: req.dto.restock ?? [],
    performedById: req.staffId,
  });
  // Points and coupon, same transaction (BE-CUS-21).
  await deps.settlePromotions(tx, {
    businessId: req.businessId,
    order: payment.order,
    orderPaymentStatus: applied.state.paymentStatus,
  });
  const drawerRecorded = await cashOutOfDrawer(deps, tx, req, located);
  return { ...applied, drawerRecorded, stockStates };
}

/** The local refund's transaction body, under the order and payment locks. */
async function localRefundTx(
  deps: RefundDeps,
  tx: Tx,
  req: LocalRefundRequest,
): Promise<LocalRefundOutcome> {
  const payment = await lockPaymentForRefund(tx, req);
  await assertNoPendingRefund(tx, req);
  assertRefundable(payment, 0, req.dto.amount);
  const entry: RefundEntry = {
    id: randomUUID(),
    amount: req.dto.amount,
    reason: req.dto.reason,
    refundedBy: req.staffId,
    refundedAt: new Date().toISOString(),
    method: req.dto.refundMethod,
  };
  const applied = await applyRefund(tx, {
    businessId: req.businessId,
    payment,
    entry,
    staffId: req.staffId,
    context: req.context,
    // QA P2-13: on record when card / UPI money went back in cash.
    auditDetails: req.cashForNonCash
      ? { cashForNonCash: { paidBy: req.paidBy } }
      : {},
  });
  await tx.refund.create({ data: localRefundRow(req, entry, applied) });
  return localRefundEffects(deps, tx, req, {
    payment,
    refundId: entry.id,
    applied,
    refundedAt: entry.refundedAt,
  });
}

/**
 * A concurrent send of the same key committed first (it held the order and
 * payment locks); this one's refund, balance change and drawer entry rolled
 * back. Return the winner's; anything else is rethrown. CH-FX3: only a
 * clash on a request-key constraint counts (`isIdempotencyConflict`, as the
 * gateway path): a clash on any other unique column is a real failure.
 */
async function answerFromWinner(
  deps: RefundDeps,
  req: LocalRefundRequest,
  error: unknown,
) {
  if (!isIdempotencyConflict(error)) throw error;
  const raced = await findRefundByClientKey(
    deps.prisma,
    req.businessId,
    req.clientKey.key,
  );
  if (!raced) throw error;
  return replayRefund(deps, {
    businessId: req.businessId,
    prior: raced,
    paymentId: req.paymentId,
    fingerprint: req.clientKey.hash,
    staffId: req.staffId,
    context: req.context,
  });
}

/** The answer to a recorded local refund, after its commit. */
async function localRefundResponse(
  deps: RefundDeps,
  req: LocalRefundRequest,
  outcome: LocalRefundOutcome,
) {
  deps.notifyRefund(req.businessId, { orderId: req.orderId });
  if (outcome.stockStates?.length) {
    deps.restock?.emit(req.businessId, outcome.stockStates);
  }
  const drawerWarning = await deps.drawerWarningFor(
    req.businessId,
    outcome.drawerRecorded,
  );
  return {
    message: 'Refund processed successfully',
    payment: outcome.updated,
    refundAmount: req.dto.amount,
    orderPaymentStatus: outcome.state.paymentStatus,
    balanceDue: outcome.state.balanceDue,
    ...(outcome.drawerRecorded !== undefined && {
      drawerRecorded: outcome.drawerRecorded,
    }),
    ...(drawerWarning && { drawerWarning }),
    ...(req.cashForNonCash && {
      refundWarning: cashForNonCashWarning(req.paidBy),
    }),
  };
}

/**
 * A local refund (cash, other, and payments that never went through a
 * gateway), recorded in one transaction under the order and payment locks;
 * a cash refund leaves the drawer in the same transaction.
 */
export async function processLocalRefund(
  deps: RefundDeps,
  req: LocalRefundRequest,
) {
  let outcome: LocalRefundOutcome;
  try {
    outcome = await deps.prisma.$transaction((tx) =>
      localRefundTx(deps, tx, req),
    );
  } catch (error) {
    return answerFromWinner(deps, req, error);
  }
  return localRefundResponse(deps, req, outcome);
}
