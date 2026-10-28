import { Prisma } from '@prisma/client';
import { balanceSheetLines, bsTotals } from 'src/modules/ledger';
import {
  aggregateHqBalanceSheet,
  hqBalanceSheetCsv,
  interBranchCounterpart,
  matchedBranchBalances,
  type HqBsOutletCtx,
  type HqBsSumRow,
} from './hq-balance-sheet';
import { outletsWithBooks } from './hq-outlet-access';
import { HqBalanceSheetService } from './hq-balance-sheet.service';

/**
 * RX-45 HQ balance sheet: each outlet column = that outlet's own balance
 * sheet, currency blocks never summed, the branch accounts between outlets
 * of a block merged (what cancels is reported, the net is goods in
 * transit), a branch account with an outside outlet left alone, an outlet
 * that hadn't joined by the date left out, money stripped for roles
 * without it.
 */

const D = (v: number | string) => new Prisma.Decimal(v);
const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const X = 'cccccccc-0000-4000-8000-00000000000c';
const U = 'dddddddd-0000-4000-8000-00000000000d';

function ctx(id: string, o: Partial<HqBsOutletCtx> = {}): HqBsOutletCtx {
  return {
    businessId: id,
    name: id.slice(0, 1).toUpperCase(),
    kind: 'store',
    currency: 'INR',
    coverage: 'covered',
    graceUntil: null,
    link: null,
    included: true,
    lockedThrough: null,
    ...o,
  };
}

const row = (
  business_id: string,
  code: string,
  type: string,
  group_code: string,
  debit: number,
  credit: number,
  win: 'all' | 'year' = 'all',
): HqBsSumRow => ({
  business_id,
  win,
  id: `${business_id}:${code}`,
  code,
  name: code,
  type,
  group_code,
  debit: D(debit),
  credit: D(credit),
});

/**
 * A (warehouse) sent B goods worth 1,000 by challan; B received 800 so far
 * (200 in transit at A's books). U is another currency with a branch
 * account on A that must not be merged (other block).
 */
const SUMS: HqBsSumRow[] = [
  // A: cash 5,000 capital; stock 4,000 − 1,000 sent; transit 200; branch B debit 800.
  row(A, 'cash', 'asset', 'cash', 5000, 0),
  row(A, 'inventory', 'asset', 'stock_in_hand', 4000, 1000),
  row(A, 'stock_in_transit', 'asset', 'stock_in_hand', 1000, 800),
  row(A, `inter_branch.${B}`, 'liability', 'branch_divisions', 800, 0),
  row(A, `inter_branch.${X}`, 'liability', 'branch_divisions', 0, 300),
  row(A, 'capital', 'equity', 'capital', 0, 9000),
  row(A, 'inventory', 'asset', 'stock_in_hand', 300, 0),
  // B: stock 800 from A; a sale 500 at cost 300 this year.
  row(B, 'inventory', 'asset', 'stock_in_hand', 800, 300),
  row(B, `inter_branch.${A}`, 'liability', 'branch_divisions', 0, 800),
  row(B, 'cash', 'asset', 'cash', 500, 0),
  row(B, 'sales.gst.5', 'income', 'sales', 0, 500),
  row(B, 'cogs', 'expense', 'direct_expenses', 300, 0),
  row(B, 'sales.gst.5', 'income', 'sales', 0, 500, 'year'),
  row(B, 'cogs', 'expense', 'direct_expenses', 300, 0, 'year'),
  // U: USD outlet.
  row(U, 'cash', 'asset', 'cash', 10, 0),
  row(U, 'capital', 'equity', 'capital', 0, 10),
];

describe('HQ balance sheet (RX-45)', () => {
  const outlets = [
    ctx(A, { kind: 'warehouse' }),
    ctx(B),
    ctx(U, { currency: 'USD' }),
  ];

  it('each outlet column is its own balance sheet; every block balances', () => {
    const r = aggregateHqBalanceSheet({ outlets, sums: SUMS, money: true });
    const own = (id: string) =>
      bsTotals(
        balanceSheetLines(
          SUMS.filter((s) => s.business_id === id && s.win === 'all').map(
            (s) => ({
              ...s,
              debit: D(String(s.debit)),
              credit: D(String(s.credit)),
            }),
          ),
          SUMS.filter((s) => s.business_id === id && s.win === 'year').map(
            (s) => ({
              ...s,
              debit: D(String(s.debit)),
              credit: D(String(s.credit)),
            }),
          ),
        ),
      );
    for (const id of [A, B, U]) {
      const o = r.outlets.find((x) => x.businessId === id)!;
      expect(o.totals!.assets).toBe(own(id).assets.toFixed(2));
      expect(o.totals!.balanced).toBe(true);
    }
    expect(r.currencies.map((c) => c.currency)).toEqual(['INR', 'USD']);
    for (const c of r.currencies) expect(c.consolidated.balanced).toBe(true);
  });

  it('branch accounts between outlets of a block merge into one row; the net is goods in transit', () => {
    const [inr] = aggregateHqBalanceSheet({
      outlets,
      sums: SUMS,
      money: true,
    }).currencies;
    const branch = inr.rows.find((x) => x.key === 'inter_branch')!;
    // A is owed 800 (debit: −800 as a liability), B owes 800.
    expect(branch.amounts).toEqual(['-800.00', '800.00']);
    expect(branch.outletTotal).toBe('0.00');
    expect(branch.eliminated).toBe('800.00');
    expect(inr.eliminated).toBe('800.00');
    expect(inr.interBranchDifference).toBe('0.00');
    // A's account with X (not a column) stays a balance with an outside party.
    expect(
      inr.rows.find((x) => x.code === `inter_branch.${X}`)!.outletTotal,
    ).toBe('300.00');
    // Profit lines: B's 200 this year.
    expect(
      inr.rows.find((x) => x.kind === 'current_year_profit')!.outletTotal,
    ).toBe('200.00');
  });

  it('a pair that hasn’t cleared leaves the difference (in transit) and still balances', () => {
    const sums = SUMS.map((s) =>
      s.business_id === B && s.code === `inter_branch.${A}`
        ? { ...s, credit: D(700) }
        : s.business_id === B && s.code === 'inventory'
          ? { ...s, debit: D(700) }
          : s,
    );
    const [inr] = aggregateHqBalanceSheet({
      outlets,
      sums,
      money: true,
    }).currencies;
    expect(inr.eliminated).toBe('700.00');
    expect(inr.interBranchDifference).toBe('-100.00');
    expect(inr.consolidated.balanced).toBe(true);
  });

  it('narrowed to one outlet nothing merges; an outlet not joined by the date is left out', () => {
    const one = aggregateHqBalanceSheet({
      outlets: [ctx(A)],
      sums: SUMS,
      money: true,
    });
    expect(one.currencies[0].rows.some((x) => x.key === 'inter_branch')).toBe(
      false,
    );
    expect(
      one.currencies[0].rows.find((x) => x.code === `inter_branch.${B}`)!
        .outletTotal,
    ).toBe('-800.00');
    const late = aggregateHqBalanceSheet({
      outlets: [ctx(A), ctx(B, { included: false })],
      sums: SUMS,
      money: true,
    });
    expect(late.currencies[0].outletIds).toEqual([A]);
    expect(late.outlets.find((o) => o.businessId === B)!.totals).toBeNull();
  });

  it('no money: names only, no figures, no blocks', () => {
    const r = aggregateHqBalanceSheet({ outlets, sums: SUMS, money: false });
    expect(r.currencies).toEqual([]);
    expect(r.outlets.every((o) => o.totals === null)).toBe(true);
  });

  it('matched branch balances and counterpart ids', () => {
    expect(interBranchCounterpart(`inter_branch.${A}`)).toBe(A);
    expect(interBranchCounterpart('cash')).toBeNull();
    const bal: Record<string, number> = {
      [`${A}|${B}`]: -500,
      [`${B}|${A}`]: 300,
      [`${A}|${X}`]: 40,
      [`${X}|${A}`]: 60,
    };
    expect(
      matchedBranchBalances([A, B, X], (a, b) =>
        D(bal[`${a}|${b}`] ?? 0),
      ).toFixed(2),
    ).toBe('300.00');
  });

  it('CSV: a block per currency with outlet columns, brand total and the difference', () => {
    const r = aggregateHqBalanceSheet({ outlets, sums: SUMS, money: true });
    const csv = hqBalanceSheetCsv({
      asOf: '2026-10-27',
      outlets: r.outlets,
      currencies: r.currencies,
    });
    expect(csv).toContain('Branch accounts (between these outlets)');
    expect(csv).toContain('Inter-branch difference (in transit)');
    expect(csv).toContain('USD');
  });
});

describe('HQ Books links (RX-45: the RX-44 "Books are turned off" report)', () => {
  it('only outlets with Books on get a Books link; the journal is read either way', async () => {
    const prisma = {
      business: {
        findMany: jest.fn().mockResolvedValue([
          { id: A, enabledFeatures: ['pos', 'accounting-ledgers'] },
          { id: B, enabledFeatures: ['pos'] },
        ]),
      },
    };
    const on = await outletsWithBooks(prisma as never, [A, B]);
    expect([...on]).toEqual([A]);
    expect(prisma.business.findMany).toHaveBeenCalledWith({
      where: { id: { in: [A, B] } },
      select: { id: true, enabledFeatures: true },
    });
    const r = aggregateHqBalanceSheet({
      outlets: [ctx(A, { booksOn: true }), ctx(B, { booksOn: false })],
      sums: SUMS,
      money: true,
    });
    expect(r.outlets.map((o) => o.booksOn)).toEqual([true, false]);
    expect(r.outlets[1].totals).not.toBeNull();
  });
});

// CS-1 characterization of the journal read behind the report.
describe('HqBalanceSheetService journal read', () => {
  const head = { id: 'acc', code: 'sales', name: 'Sales', type: 'income' };
  const row = (business_id: string, currency: string, extra = {}) => ({
    business_id,
    currency,
    ...head,
    group_code: 'sales',
    debit: '0',
    credit: '100',
    ...extra,
  });

  it('keeps each outlet’s own currency, and year rows from its own year start', async () => {
    const $queryRaw = jest.fn((sql: { sql: string; values: unknown[] }) =>
      Promise.resolve(
        sql.sql.includes('s.month')
          ? [
              row(A, 'INR', { month: new Date('2026-03-01T00:00:00Z') }),
              row(A, 'INR', { month: '2026-04-01' }),
              row(A, 'USD', { month: '2026-05-01' }),
              row(B, 'USD', { month: new Date('2026-01-01T00:00:00Z') }),
              row('other', 'INR', { month: '2026-05-01' }),
            ]
          : [row(A, 'INR'), row(A, 'USD'), row(B, 'USD')],
      ),
    );
    const svc = new HqBalanceSheetService({ $queryRaw } as never);
    const out = await (
      svc as unknown as {
        read: (...a: unknown[]) => Promise<Array<Record<string, unknown>>>;
      }
    ).read(
      [A, B],
      '2026-10-27',
      new Map([
        [A, '2026-04-01'],
        [B, '2026-01-01'],
      ]),
      new Map([
        [A, 'INR'],
        [B, 'USD'],
      ]),
    );
    expect(out).toEqual(
      [
        { ...row(A, 'INR'), currency: undefined, win: 'all' },
        { ...row(B, 'USD'), currency: undefined, win: 'all' },
        { ...row(A, 'INR'), currency: undefined, win: 'year' },
        { ...row(B, 'USD'), currency: undefined, win: 'year' },
      ].map(({ currency: _c, ...r }) => (void _c, r)),
    );
    const sqls = $queryRaw.mock.calls.map((c) => c[0]);
    expect(sqls[1].values).toEqual(expect.arrayContaining(['2026-01-01']));
  });
});
