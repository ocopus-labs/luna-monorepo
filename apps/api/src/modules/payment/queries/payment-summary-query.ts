import type { BusinessId } from '@ocopus/domain';
import {
  businessFinanceContext,
  financeDayRange,
  formatDateOnlyInTz,
  parseFinanceRange,
  rangeForPeriod,
  type DayPeriod,
} from 'src/lib/common';
import type { PaymentSummary } from '../interfaces';
import { foldPaymentSummary, toMinorUnits } from '../payment-summary';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { paymentFlows } from './payment-summary-flows';
import type { PaymentQueryDeps, PaymentSummaryQuery } from './queries.types';

/** A resolved summary window: the dates shown and the instants queried. */
export interface SummaryRange {
  from: string;
  to: string;
  start: Date;
  end: Date;
}

/** The window's `[gte, lt)` and the one currency the figures are in. */
interface SummaryScope {
  businessId: BusinessId;
  window: { gte: Date; lt: Date };
  currency: string;
}

/** A rolling period's whole days, as a summary window. */
function periodRange(
  period: string,
  timeZone: string,
  now: Date,
): SummaryRange {
  const r = rangeForPeriod(period as DayPeriod, timeZone, now);
  return {
    from: formatDateOnlyInTz(r.start, timeZone),
    // `end` is the next day's midnight; the last whole day is the one before.
    to: formatDateOnlyInTz(new Date(r.end.getTime() - 1), timeZone),
    start: r.start,
    end: r.end,
  };
}

/**
 * Resolve the summary window: `from`/`to` (the web app, D14), else the
 * legacy `date` (one day) or rolling `period`, else today — always in the
 * business timezone.
 */
export function summaryRange(
  query: PaymentSummaryQuery,
  timeZone: string,
  now: Date,
): SummaryRange {
  if (query.from || query.to) {
    return parseFinanceRange(query.from, query.to, timeZone);
  }
  if (query.date) return parseFinanceRange(query.date, query.date, timeZone);
  if (query.period && query.period !== 'today') {
    return periodRange(query.period, timeZone, now);
  }
  return financeDayRange(timeZone, now);
}

/** A refund's payment: live, of this business, in the summary's currency. */
function livePaymentIn(s: SummaryScope) {
  return {
    businessId: s.businessId,
    deletedAt: null,
    currency: s.currency,
  };
}

/** Payments taken in the window, by method and status (disputed UPI out). */
function paymentGroups(deps: PaymentQueryDeps, s: SummaryScope) {
  return deps.prisma.payment.groupBy({
    by: ['method', 'status'],
    where: {
      businessId: s.businessId,
      deletedAt: null,
      createdAt: s.window,
      currency: s.currency,
      // OFF-06: a UPI payment marked not received took no money.
      OR: [{ verification: null }, { verification: { not: 'disputed' } }],
    },
    _count: { _all: true },
    _sum: { amount: true, tipAmount: true },
  });
}

/** Completed refunds whose `refundedAt` is in the window, by method. */
function refundGroups(deps: PaymentQueryDeps, s: SummaryScope) {
  return deps.prisma.refund.groupBy({
    by: ['method'],
    where: {
      businessId: s.businessId,
      status: 'completed',
      refundedAt: s.window,
      payment: livePaymentIn(s),
    },
    _count: { _all: true },
    _sum: { amount: true },
  });
}

/** Pending self-reports taken in the window (never in gross). */
function selfReportTotals(deps: PaymentQueryDeps, s: SummaryScope) {
  return deps.prisma.payment.aggregate({
    where: {
      businessId: s.businessId,
      deletedAt: null,
      status: 'pending',
      idempotencyKey: { startsWith: 'self-report:' },
      createdAt: s.window,
      currency: s.currency,
    },
    _count: { _all: true },
    _sum: { amount: true },
  });
}

/**
 * Pending gateway refunds are a state, not an event: every one still
 * waiting now, whenever it was started.
 */
function pendingRefundTotal(deps: PaymentQueryDeps, s: SummaryScope) {
  return deps.prisma.refund.aggregate({
    where: {
      businessId: s.businessId,
      status: 'pending',
      payment: livePaymentIn(s),
    },
    _sum: { amount: true },
  });
}

/**
 * Cash-basis payment summary (BE-FIN-10, D2), from SQL aggregates:
 *  - gross: money received by payments taken in the window (completed, and
 *    those refunded since: the refund is counted on its own day);
 *  - refunded: completed refunds whose `refundedAt` is in the window,
 *    whatever day the sale was;
 *  - net = gross − refunded (can be negative);
 *  - pending self-reports separately (never in gross), failed as a count.
 * Per method: payments by `Payment.method`, refunds by `Refund.method`;
 * unrecognised methods land in `other`. Minor units throughout. One figure
 * is money in one currency: rows taken in another (an order placed before
 * the business changed currency) are left out, not added.
 */
export async function getPaymentSummary(
  deps: PaymentQueryDeps,
  businessId: BusinessId,
  query: PaymentSummaryQuery,
): Promise<{ summary: PaymentSummary }> {
  const { timeZone, currency } = await businessFinanceContext(
    deps.prisma,
    businessId,
  );
  const range = summaryRange(query, timeZone, new Date());
  const scope: SummaryScope = {
    businessId,
    window: { gte: range.start, lt: range.end },
    currency,
  };
  // Five reads: through the per-request fan-out cap (throughput-tuning §5).
  const run = limitConcurrency(dbFanoutLimit());
  const [payments, refunds, selfReports, pendingRefunds, flows] =
    await Promise.all([
      run(() => paymentGroups(deps, scope)),
      run(() => refundGroups(deps, scope)),
      run(() => selfReportTotals(deps, scope)),
      run(() => pendingRefundTotal(deps, scope)),
      // UI-4d: channel × method and the UPI still to verify (same window and currency).
      run(() => paymentFlows(deps, scope)),
    ]);
  return {
    summary: {
      ...foldPaymentSummary({
        from: range.from,
        to: range.to,
        timeZone,
        currency,
        asOf: new Date().toISOString(),
        payments: payments.map((g) => ({
          method: g.method,
          status: g.status,
          count: g._count._all,
          amountMinor: toMinorUnits(g._sum.amount),
          tipsMinor: toMinorUnits(g._sum.tipAmount),
        })),
        refunds: refunds.map((g) => ({
          method: g.method,
          count: g._count._all,
          amountMinor: toMinorUnits(g._sum.amount),
        })),
        selfReport: {
          count: selfReports._count._all,
          amountMinor: toMinorUnits(selfReports._sum.amount),
        },
        pendingRefundMinor: toMinorUnits(pendingRefunds._sum.amount),
      }),
      byChannel: flows.byChannel,
      toVerify: flows.toVerify,
    },
  };
}
