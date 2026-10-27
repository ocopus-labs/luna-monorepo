import { Prisma } from '@prisma/client';
import {
  comparisonRange,
  grossMarginPct,
  lastYearKey,
  pnlSection,
  pnlStatement,
  pnlTotals,
} from './profit-and-loss';
import { LedgerService } from './ledger.service';

describe('LedgerService.profitAndLoss with a comparison (Books)', () => {
  it('reads the comparison period, fills per-head comparisons and the lock', async () => {
    const asked: unknown[][] = [];
    const cur = [
      head('sales.gst.5', 'income', 'sales', 0, 1_000),
      head('cogs', 'expense', 'direct_expenses', 600, 0),
    ];
    const prev = [head('sales.gst.5', 'income', 'sales', 0, 800)];
    const prisma = {
      business: {
        findUnique: jest.fn(() =>
          Promise.resolve({ currency: 'INR', timezone: 'Asia/Kolkata' }),
        ),
      },
      ledgerPeriodLock: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            lockedThrough: new Date('2026-09-30T00:00:00Z'),
            updatedAt: new Date(),
          }),
        ),
      },
      $queryRaw: jest.fn((q: { values: unknown[] }) => {
        asked.push(q.values);
        return Promise.resolve(asked.length === 1 ? cur : prev);
      }),
    };
    const r = await new LedgerService(prisma as never).profitAndLoss('b1', {
      from: '2026-10-01',
      to: '2026-10-27',
      compare: 'previous',
    });
    // The second read is 1–27 September (month to date → the month before).
    expect(asked[1]).toEqual(
      expect.arrayContaining(['2026-09-27', '2026-09-01']),
    );
    expect(r.compare).toBe('previous');
    expect(r.comparison).toMatchObject({
      from: '2026-09-01',
      to: '2026-09-27',
      revenue: 800,
      netProfit: 800,
    });
    expect(r.totals).toMatchObject({
      revenue: 1000,
      costOfSales: 600,
      grossProfit: 400,
      grossMarginPct: 40,
    });
    expect(r.expenses[0]).toMatchObject({
      section: 'cost_of_sales',
      amount: 600,
      comparison: 0,
    });
    expect(r.income[0]).toMatchObject({
      section: 'revenue',
      amount: 1000,
      comparison: 800,
    });
    expect(r.lockedThrough).toBe('2026-09-30');
  });
});

/**
 * RX-44: the P&L arithmetic an outlet's Books and HQ share: sections by the
 * chart's Tally groups, gross profit and margin, the comparison periods.
 */

const D = (v: number | string) => new Prisma.Decimal(v);
const head = (
  code: string,
  type: string,
  group_code: string,
  debit: number,
  credit: number,
) => ({
  id: code,
  code,
  name: code,
  type,
  group_code,
  debit: D(debit),
  credit: D(credit),
});

describe('pnlSection', () => {
  it('sorts heads by their Tally group', () => {
    expect(pnlSection('income', 'sales')).toBe('revenue');
    expect(pnlSection('income', 'direct_incomes')).toBe('revenue');
    expect(pnlSection('income', 'indirect_incomes')).toBe('other_income');
    expect(pnlSection('expense', 'direct_expenses')).toBe('cost_of_sales');
    expect(pnlSection('expense', 'purchase')).toBe('cost_of_sales');
    expect(pnlSection('expense', 'indirect_expenses')).toBe('expenses');
    expect(pnlSection('asset', 'cash')).toBeNull();
    expect(pnlSection('liability', 'branch_divisions')).toBeNull();
  });
});

describe('pnlStatement', () => {
  const rows = [
    head('sales.gst.5', 'income', 'sales', 0, 10_000),
    head('sales_returns.gst.5', 'income', 'sales', 500, 0),
    head('delivery_charges', 'income', 'direct_incomes', 0, 200),
    head('cogs', 'expense', 'direct_expenses', 6_000, 0),
    head('stock_adj.wastage', 'expense', 'direct_expenses', 150.5, 0),
    head('expense.cat.rent', 'expense', 'indirect_expenses', 2_000, 0),
    head('discount_allowed', 'expense', 'indirect_expenses', 300, 0),
    head('cash', 'asset', 'cash', 9_000, 0),
    head('inter_branch.x', 'liability', 'branch_divisions', 400, 0),
  ];

  it('revenue − cost of sales = gross profit; net = all income − all expenses', () => {
    const st = pnlStatement(rows, null);
    expect(st.lines.map((l) => l.account.code)).toEqual([
      'cogs',
      'discount_allowed',
      'expense.cat.rent',
      'stock_adj.wastage',
      'delivery_charges',
      'sales.gst.5',
      'sales_returns.gst.5',
    ]);
    const t = st.totals;
    expect(t.revenue.toFixed(2)).toBe('9700.00');
    expect(t.costOfSales.toFixed(2)).toBe('6150.50');
    expect(t.grossProfit.toFixed(2)).toBe('3549.50');
    expect(t.grossMarginPct).toBe(36.6);
    expect(t.expenses.toFixed(2)).toBe('2300.00');
    expect(t.totalIncome.toFixed(2)).toBe('9700.00');
    expect(t.totalExpenses.toFixed(2)).toBe('8450.50');
    expect(t.netProfit.toFixed(2)).toBe('1249.50');
    expect(st.comparison).toBeNull();
    expect(st.lines.every((l) => l.comparison === null)).toBe(true);
  });

  it('with a comparison: heads of either period, 0 where absent, its own totals', () => {
    const before = [
      head('sales.gst.5', 'income', 'sales', 0, 8_000),
      head('cogs', 'expense', 'direct_expenses', 5_000, 0),
      head('expense.cat.power', 'expense', 'indirect_expenses', 700, 0),
    ];
    const st = pnlStatement(rows, before);
    const by = new Map(st.lines.map((l) => [l.account.code, l]));
    expect(by.get('sales.gst.5').comparison.toFixed(2)).toBe('8000.00');
    expect(by.get('delivery_charges').comparison.toFixed(2)).toBe('0.00');
    expect(by.get('expense.cat.power').amount.toFixed(2)).toBe('0.00');
    expect(by.get('expense.cat.power').comparison.toFixed(2)).toBe('700.00');
    expect(st.comparison.grossProfit.toFixed(2)).toBe('3000.00');
    expect(st.comparison.grossMarginPct).toBe(37.5);
    expect(st.comparison.netProfit.toFixed(2)).toBe('2300.00');
    // The current period's totals are unchanged by the comparison.
    expect(st.totals.netProfit.toFixed(2)).toBe('1249.50');
  });

  it('a loss and no revenue: margin is null, never a division by zero', () => {
    const st = pnlStatement(
      [head('expense.cat.rent', 'expense', 'indirect_expenses', 100, 0)],
      null,
    );
    expect(st.totals.grossMarginPct).toBeNull();
    expect(st.totals.netProfit.toFixed(2)).toBe('-100.00');
    expect(grossMarginPct(D(-10), D(-100))).toBeNull();
    expect(grossMarginPct(D(1), D(3))).toBe(33.3);
  });

  it('section totals add paisa amounts exactly', () => {
    const t = pnlTotals([
      { section: 'revenue', amount: D('0.1') },
      { section: 'revenue', amount: D('0.2') },
      { section: 'cost_of_sales', amount: D('0.15') },
    ]);
    expect(t.revenue.toFixed(2)).toBe('0.30');
    expect(t.grossProfit.toFixed(2)).toBe('0.15');
    expect(t.grossMarginPct).toBe(50);
  });
});

describe('comparisonRange', () => {
  it('previous: a whole month → the month before', () => {
    expect(comparisonRange('2026-10-01', '2026-10-31', 'previous')).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    expect(comparisonRange('2026-03-01', '2026-03-31', 'previous')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('previous: whole months (a quarter) → the same number of months before', () => {
    expect(comparisonRange('2026-07-01', '2026-09-30', 'previous')).toEqual({
      from: '2026-04-01',
      to: '2026-06-30',
    });
    expect(comparisonRange('2026-01-01', '2026-02-28', 'previous')).toEqual({
      from: '2025-11-01',
      to: '2025-12-31',
    });
  });

  it('previous: month to date → the previous month to the same day, clamped', () => {
    expect(comparisonRange('2026-10-01', '2026-10-27', 'previous')).toEqual({
      from: '2026-09-01',
      to: '2026-09-27',
    });
    expect(comparisonRange('2026-03-01', '2026-03-30', 'previous')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('previous: any other range → the same number of days just before', () => {
    expect(comparisonRange('2026-10-10', '2026-10-16', 'previous')).toEqual({
      from: '2026-10-03',
      to: '2026-10-09',
    });
    expect(comparisonRange('2026-04-01', '2026-10-27', 'previous')).toEqual({
      from: '2025-09-03',
      to: '2026-03-31',
    });
  });

  it('last year: the same dates; 29 February and month ends', () => {
    expect(comparisonRange('2026-10-01', '2026-10-27', 'last_year')).toEqual({
      from: '2025-10-01',
      to: '2025-10-27',
    });
    expect(comparisonRange('2028-02-01', '2028-02-29', 'last_year')).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
    expect(comparisonRange('2027-02-01', '2027-02-28', 'last_year')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(comparisonRange('2029-02-01', '2029-02-28', 'last_year')).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(lastYearKey('2028-02-29')).toBe('2027-02-28');
  });
});
