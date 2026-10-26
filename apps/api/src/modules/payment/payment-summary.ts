import {
  ON_ACCOUNT_TENDER,
  ORDER_PAYMENT_METHODS,
  RECEIVED_PAYMENT_STATUSES,
  isNonMoneyMethod,
} from '@ocopus/domain';
import type { PaymentMethod, PaymentSummary } from './interfaces';

/**
 * Fold the summary's SQL aggregates into the response (BE-FIN-10, D2). Pure,
 * so the cash-basis rules are unit-tested without a database. Every input
 * amount is in minor units; the output is converted back once.
 */

export interface SummaryPaymentGroup {
  method: string;
  status: string;
  count: number;
  amountMinor: number;
  /** QA P0-5: tips on these payments (outside `amountMinor`). */
  tipsMinor?: number;
}

export interface SummaryRefundGroup {
  method: string;
  count: number;
  amountMinor: number;
}

export interface SummaryInput {
  from: string;
  to: string;
  timeZone: string;
  currency: string;
  asOf: string;
  payments: readonly SummaryPaymentGroup[];
  refunds: readonly SummaryRefundGroup[];
  selfReport: { count: number; amountMinor: number };
  pendingRefundMinor: number;
}

/** Minor units of a Prisma `Decimal | number | string | null` sum. */
export function toMinorUnits(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const bucketOf = (method: string): PaymentMethod =>
  (ORDER_PAYMENT_METHODS as readonly string[]).includes(method)
    ? (method as PaymentMethod)
    : 'other';

export function foldPaymentSummary(input: SummaryInput): PaymentSummary {
  const m = Object.fromEntries(
    ORDER_PAYMENT_METHODS.map((k) => [
      k,
      { count: 0, gross: 0, refunds: 0, tips: 0 },
    ]),
  ) as Record<
    PaymentMethod,
    { count: number; gross: number; refunds: number; tips: number }
  >;

  let gross = 0;
  let tips = 0;
  let settledCount = 0;
  let failedCount = 0;
  // RX-31: on account is a receivable, reported beside the money.
  const receivable = { count: 0, onAccount: 0, refunds: 0 };
  for (const g of input.payments) {
    if (
      g.method === ON_ACCOUNT_TENDER &&
      (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(g.status)
    ) {
      receivable.count += g.count;
      receivable.onAccount += g.amountMinor;
    }
    // ORD-5: a payment with return credit took no money (the credit note of
    // the exchange return gave none back either): never money received.
    if (isNonMoneyMethod(g.method)) continue;
    if ((RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(g.status)) {
      const b = m[bucketOf(g.method)];
      b.count += g.count;
      b.gross += g.amountMinor;
      gross += g.amountMinor;
      settledCount += g.count;
      // QA P0-5: tips beside gross, never in it (not a sale, no GST).
      b.tips += g.tipsMinor ?? 0;
      tips += g.tipsMinor ?? 0;
    } else if (g.status === 'failed') {
      failedCount += g.count;
    }
  }

  let refunded = 0;
  let refundCount = 0;
  for (const r of input.refunds) {
    if (r.method === ON_ACCOUNT_TENDER) receivable.refunds += r.amountMinor;
    // ORD-5: a return given as credit (`exchange_credit`) paid out no money.
    if (isNonMoneyMethod(r.method)) continue;
    m[bucketOf(r.method)].refunds += r.amountMinor;
    refunded += r.amountMinor;
    refundCount += r.count;
  }

  const byMethod = Object.fromEntries(
    ORDER_PAYMENT_METHODS.map((k) => {
      const b = m[k];
      const net = (b.gross - b.refunds) / 100;
      return [
        k,
        {
          count: b.count,
          gross: b.gross / 100,
          refunds: b.refunds / 100,
          net,
          amount: net,
          tips: b.tips / 100,
        },
      ];
    }),
  ) as PaymentSummary['byMethod'];

  const net = (gross - refunded) / 100;
  const pendingSelfReportAmount = input.selfReport.amountMinor / 100;
  return {
    from: input.from,
    to: input.to,
    timeZone: input.timeZone,
    currency: input.currency,
    asOf: input.asOf,
    grossAmount: gross / 100,
    refundedAmount: refunded / 100,
    netAmount: net,
    tipsAmount: tips / 100,
    settledCount,
    refundCount,
    pendingSelfReportAmount,
    pendingSelfReportCount: input.selfReport.count,
    pendingRefundAmount: input.pendingRefundMinor / 100,
    failedCount,
    byMethod,
    receivable: {
      count: receivable.count,
      onAccount: receivable.onAccount / 100,
      refunds: receivable.refunds / 100,
      net: (receivable.onAccount - receivable.refunds) / 100,
    },
    totalAmount: net,
    totalPayments: settledCount,
    pendingAmount: pendingSelfReportAmount,
  };
}
