jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/payment/payment.service', () => ({
  PaymentService: class PaymentService {},
}));
jest.mock('src/modules/cash-drawer/cash-drawer.service', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/expense/expense.service', () => ({
  ExpenseService: class ExpenseService {},
}));

import type { Prisma } from '@prisma/client';
import { AnalyticsService, paidByMethodFor } from './analytics.service';

/**
 * The overview's comparison wiring (analytics-brief D4): the figures'
 * deltas compare today with last week's same weekday *up to the same time*,
 * while the hour chart's ghost draws that whole day.
 */
describe('AnalyticsService.getOverview comparison windows', () => {
  // Sat 10 Oct 2026, 14:05 IST.
  const NOW = new Date('2026-10-10T08:35:00.000Z');
  const CUT = new Date('2026-10-03T08:35:00.000Z'); // last Sat, 14:05 IST
  const DAY_END = new Date('2026-10-03T18:30:00.000Z'); // last Sat, midnight after

  function build() {
    const calls: Prisma.Sql[] = [];
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          enabledFeatures: ['pos', 'orders', 'analytics'],
        }),
      },
      order: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn((q: Prisma.Sql) => {
        calls.push(q);
        return Promise.resolve([]);
      }),
    };
    const payments = {
      getPaymentSummary: jest.fn().mockResolvedValue({
        summary: {
          netAmount: 0,
          pendingSelfReportAmount: 0,
          pendingSelfReportCount: 0,
          pendingRefundAmount: 0,
        },
      }),
    };
    const drawers = {
      getCurrentSession: jest.fn().mockResolvedValue({ session: null }),
    };
    const expenses = { getSummary: jest.fn() };
    const service = new AnalyticsService(
      prisma as never,
      payments as never,
      drawers as never,
      expenses as never,
    );
    return { service, calls, expenses };
  }

  const hasDate = (q: Prisma.Sql, d: Date) =>
    q.values.some((v) => v instanceof Date && +v === +d);

  it('deltas stop at the same time last week; the ghost covers the whole day', async () => {
    const { service, calls } = build();
    const o = await service.getOverview('r-1', {}, 'accountant', NOW);
    expect(o.comparison).toEqual({
      mode: 'same_weekday',
      from: '2026-10-03',
      to: '2026-10-03',
      cutoff: '14:05',
    });
    const isHour = (q: Prisma.Sql) => q.text.includes('EXTRACT(HOUR');
    const sales = calls.filter(
      (q) => q.text.includes('WITH inv AS') && !isHour(q),
    );
    const hours = calls.filter(isHour);
    // The previous figures end at 14:05 last Saturday, never at its midnight.
    expect(sales.some((q) => hasDate(q, CUT))).toBe(true);
    expect(sales.some((q) => hasDate(q, DAY_END))).toBe(false);
    // The hour ghost is the whole of last Saturday: orders placed, and (CQ-5)
    // net sales by the headline's rule.
    const ghost = hours.filter((q) => hasDate(q, DAY_END));
    expect(ghost.some((q) => q.text.includes('WITH inv AS'))).toBe(true);
    expect(ghost.some((q) => !q.text.includes('WITH inv AS'))).toBe(true);
  });

  it('no profit for ACCOUNTANT, and expenses are never read', async () => {
    const { service, expenses } = build();
    const o = await service.getOverview('r-1', {}, 'accountant', NOW);
    expect(o.profit).toBeNull();
    expect(expenses.getSummary).not.toHaveBeenCalled();
  });

  it('UI-4h tiles: pieces and paid-by read the same cut window as the deltas', async () => {
    const { service, calls } = build();
    const o = await service.getOverview('r-1', {}, 'accountant', NOW);
    expect(o.figures.itemsSold).toEqual({
      value: 0,
      compare: { previous: 0, change: 0, changePct: null },
    });
    expect(o.figures.paidBy).toMatchObject({
      method: 'upi',
      share: null,
      previousShare: null,
    });
    expect(o.figures.methods).toEqual([]);
    const tiles = calls.filter((q) => q.text.includes("'previous'"));
    expect(tiles).toHaveLength(2);
    for (const q of tiles) {
      expect(hasDate(q, CUT)).toBe(true);
      expect(q.values).toContain('r-1');
    }
    expect(o.spark).toHaveLength(14);
    expect(o.spark[0]).toMatchObject({
      bills: 0,
      averageBill: null,
      itemsSold: 0,
      paidByShare: null,
    });
  });
});

describe('AnalyticsService.getOverview tile shapes', () => {
  it('methods are net of refunds (CQ-5), zeros out, largest first; a spark day averages gross ÷ bills (M9)', async () => {
    const NOW = new Date('2026-10-10T08:35:00.000Z');
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          enabledFeatures: ['analytics'],
        }),
      },
      order: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn((q: Prisma.Sql) =>
        Promise.resolve(
          // The by-day sales statement: one day with 3 bills worth 1000.00.
          q.text.includes('WITH inv AS') && q.text.includes('YYYY-MM-DD')
            ? [{ k: '2026-10-10', bills: 3, gross: '1000.00', notes: 0 }]
            : // The paid-by statement: what each method still holds.
              q.text.includes("'m:'")
              ? [
                  { k: 'm:upi', m: '500.00', t: '500.00' },
                  { k: 'm:card', m: '300.00', t: '300.00' },
                  { k: 'm:cash', m: '300.00', t: '300.00' },
                  { k: 'm:other', m: '0.00', t: '0.00' },
                ]
              : [],
        ),
      ),
    };
    const g = (gross: number) => ({
      gross,
      count: 1,
      refunds: 0,
      net: gross,
      amount: gross,
      tips: 0,
    });
    const payments = {
      getPaymentSummary: jest.fn().mockResolvedValue({
        summary: {
          netAmount: 0,
          pendingSelfReportAmount: 0,
          pendingSelfReportCount: 0,
          pendingRefundAmount: 0,
          // Gross of the cash-basis summary: never the method list's figure.
          byMethod: { cash: g(300), upi: g(900), card: g(300), other: g(0) },
        },
      }),
    };
    const service = new AnalyticsService(
      prisma as never,
      payments as never,
      {
        getCurrentSession: jest.fn().mockResolvedValue({ session: null }),
      } as never,
      { getSummary: jest.fn() } as never,
    );
    const o = await service.getOverview('r-1', {}, 'accountant', NOW);
    expect(o.figures.methods).toEqual([
      { method: 'upi', amount: 500 },
      { method: 'card', amount: 300 },
      { method: 'cash', amount: 300 },
    ]);
    const day = o.spark.find((d) => d.date === '2026-10-10');
    expect(day).toMatchObject({ bills: 3, averageBill: 333.33 });
  });
});

describe('paidByMethodFor', () => {
  it('UPI in India, card elsewhere', () => {
    expect(paidByMethodFor('INR')).toBe('upi');
    expect(paidByMethodFor('AED')).toBe('card');
  });
});
