import type { BusinessId, UserId } from '@ocopus/domain';
import type { Payment } from '@prisma/client';
import {
  deriveOrderPaymentState,
  loadOrderPayments,
  overpaymentPortionOfRefund,
  recomputeOrderPaymentState,
  roundMoney,
} from 'src/lib/payments';
import { assignCreditNoteNumberInTx } from 'src/modules/tax';
import type { RefundEntry } from '../interfaces';
import { refundedSoFar, settleFlaggedExcess } from './refund-amounts';
import type { RefundRequestContext, Tx } from './refund.types';

/** A payment row with the order fields a refund re-derives. */
export type RefundablePayment = Payment & {
  order: {
    id: string;
    businessId: BusinessId;
    pricing: unknown;
    invoiceNumber?: string | null;
  };
};

/** One refund that has happened, to record on its payment and order. */
export interface ApplyRefundInput {
  businessId: BusinessId;
  payment: RefundablePayment;
  entry: RefundEntry;
  staffId: UserId;
  context?: RefundRequestContext;
  auditDetails?: Record<string, unknown>;
  /**
   * ORD-4: a line return's refund. Its whole amount is the returned goods'
   * value (computed from the stored pricing), so it is all credit note:
   * no overpayment or gateway-surplus part, and the surplus flag is left
   * alone.
   */
  asReturn?: boolean;
  /**
   * QA-F1 (RCP-5): the value this refund's credit note covers, when it
   * isn't the refund's own amount. A return refunded over several
   * payments issues ONE credit note for the whole return: its first
   * refund carries the return's value, the others 0 (no note, no number).
   */
  creditNoteBase?: number;
}

type OrderPayments = Awaited<ReturnType<typeof loadOrderPayments>>;
type CreditNote = Awaited<ReturnType<typeof assignCreditNoteNumberInTx>>;

interface CreditNoteFigures {
  overpaymentAmount: number;
  creditNoteAmount: number;
}

/** The part of a refund that hands back the gateway surplus (never applied). */
function gatewaySurplusPortion(payment: Payment, amount: number): number {
  const surplus = Math.max(
    0,
    Number(
      (payment.settlementInfo as Record<string, unknown> | null)
        ?.excessAmount ?? 0,
    ),
  );
  const refundedBefore = refundedSoFar(payment.refunds);
  return Math.min(amount, Math.max(0, surplus - refundedBefore));
}

/** Σ credit notes already issued on the order's payments. */
function creditedOn(orderPayments: OrderPayments): number {
  return orderPayments.reduce(
    (sum, p) =>
      sum +
      ((p.refunds as unknown as RefundEntry[]) || []).reduce(
        (s, r) => s + Number(r.creditNoteAmount ?? r.amount ?? 0),
        0,
      ),
    0,
  );
}

/**
 * The credit note (GST) is the part that reverses invoiced value: not the
 * gateway surplus (never applied) nor an order-level overpayment (the
 * invoice total already went down when the items were removed).
 */
function creditNoteFigures(
  input: ApplyRefundInput,
  orderPayments: OrderPayments,
): CreditNoteFigures {
  const { payment, entry } = input;
  const invoiceTotal = Number(
    (payment.order.pricing as { total?: unknown } | null)?.total ?? 0,
  );
  const before = deriveOrderPaymentState(invoiceTotal, orderPayments);
  const overpaymentAmount = input.asReturn
    ? 0
    : overpaymentPortionOfRefund(payment, entry.amount, before.excess);
  const surplusPortion = input.asReturn
    ? 0
    : gatewaySurplusPortion(payment, entry.amount);
  // ORD-4: never credit more than the invoice has left to credit (its total
  // less every credit note already issued on the order), whatever the
  // refund's amount.
  const creditedBefore = creditedOn(orderPayments);
  const creditNoteBase = input.creditNoteBase ?? entry.amount;
  const creditNoteAmount = roundMoney(
    Math.min(
      Math.max(0, creditNoteBase - surplusPortion - overpaymentAmount),
      Math.max(0, invoiceTotal - creditedBefore),
    ),
  );
  return { overpaymentAmount, creditNoteAmount };
}

/** The payment row after the refund: its entry, status and surplus flag. */
function refundedPaymentData(
  input: ApplyRefundInput,
  refundEntry: RefundEntry,
) {
  const { payment, entry } = input;
  const existingRefunds = (payment.refunds as unknown as RefundEntry[]) || [];
  const newTotalRefunded = roundMoney(
    existingRefunds.reduce((sum, r) => sum + r.amount, 0) + entry.amount,
  );
  const newStatus =
    newTotalRefunded + 0.001 >= Number(payment.amount)
      ? 'refunded'
      : 'partially_refunded';
  return {
    status: newStatus,
    refunds: [...existingRefunds, refundEntry] as object[],
    ...(input.asReturn
      ? {}
      : settleFlaggedExcess(payment.settlementInfo, entry.amount)),
  };
}

/** The `payment.refund` audit row. */
function refundAuditRow(
  input: ApplyRefundInput,
  figures: CreditNoteFigures,
  creditNote: CreditNote,
  orderPaymentStatus: string,
) {
  const { payment, entry, context } = input;
  const { overpaymentAmount } = figures;
  return {
    businessId: input.businessId,
    userId: input.staffId,
    action: 'payment.refund',
    resource: 'payment',
    resourceId: payment.id,
    details: {
      paymentNumber: payment.paymentNumber,
      refundAmount: entry.amount,
      reason: entry.reason,
      refundMethod: entry.method,
      orderPaymentStatus,
      ...(overpaymentAmount > 0 && { overpaymentAmount }),
      ...(creditNote && {
        creditNoteNumber: creditNote.number,
        invoiceNumber: payment.order.invoiceNumber,
      }),
      ...input.auditDetails,
    },
    ipAddress: context?.ipAddress,
    userAgent: context?.userAgent,
  };
}

/**
 * Record a refund that has happened (local, or confirmed by the gateway) on
 * the payment, then re-derive the order. Inside the caller's transaction,
 * after lockPaymentForRefund.
 *
 * A refund never re-opens the order's balance (product rule). The part of a
 * refund that returns an order-level overpayment (the total dropped below
 * what was paid) is tagged `overpaymentAmount`, so the order stays exactly
 * settled; the rest makes it `partially_refunded` / `refunded`.
 */
export async function applyRefund(tx: Tx, input: ApplyRefundInput) {
  const { businessId, payment, entry } = input;
  const order = payment.order;
  const orderPayments = await loadOrderPayments(tx, order);
  const figures = creditNoteFigures(input, orderPayments);
  const { overpaymentAmount, creditNoteAmount } = figures;
  // CGST Rule 53: the credit note's own number, from the note series of the
  // FY the refund falls in, issued here so it commits (or rolls back) with
  // the refund. Only for an invoiced order and a refund with a credit-note
  // value; this runs once per refund (local create, or the gateway row's
  // single pending → completed flip), so a replay never issues another.
  const creditNote = await assignCreditNoteNumberInTx(tx, businessId, {
    invoiceNumber: order.invoiceNumber,
    creditNoteAmount,
    at: new Date(entry.refundedAt),
  });
  const refundEntry: RefundEntry = {
    ...entry,
    ...(overpaymentAmount > 0 && { overpaymentAmount }),
    creditNoteAmount,
    ...(creditNote && { creditNoteNumber: creditNote.number }),
  };

  const updated = await tx.payment.update({
    where: { id: payment.id },
    data: refundedPaymentData(input, refundEntry),
  });

  const state = await recomputeOrderPaymentState(tx, order);

  await tx.auditLog.create({
    data: refundAuditRow(input, figures, creditNote, state.paymentStatus),
  });

  return { updated, state, creditNoteAmount, creditNote };
}

/** What `applyRefund` recorded. */
export type AppliedRefund = Awaited<ReturnType<typeof applyRefund>>;

/** The credit note's number and FY on a `refunds` row (nothing without one). */
export function creditNoteColumns(creditNote: CreditNote): {
  creditNoteNumber?: string;
  creditNoteFinancialYear?: string;
} {
  return {
    ...(creditNote && {
      creditNoteNumber: creditNote.number,
      creditNoteFinancialYear: creditNote.financialYear,
    }),
  };
}
