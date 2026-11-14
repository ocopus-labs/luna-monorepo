/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return { ...actual, outletCoverage: jest.fn() };
});

import { outletCoverage } from 'src/lib/billing';
import { LedgerService } from 'src/modules/ledger';
import {
  aggregateHqPnl,
  clipFrom,
  firstBooksDay,
  hqPnlCsv,
  placeInWindows,
  rowKey,
  type HqPnlElimRow,
  type HqPnlOutletCtx,
  type HqPnlSumRow,
} from './hq-pnl';
import { HqPnlService } from './hq-pnl.service';

/**
 * RX-44 HQ consolidated P&L: per-outlet columns equal each outlet's own
 * Books P&L, currency buckets never summed, inter-branch eliminations only
 * between outlets that are both columns, join clipping by whole books days,
 * the lock marker, money stripping, and the tenant scope over a hand-built
 * Prisma (area managers, uncovered and console-only outlets never read).
 */

const IST = 'Asia/Kolkata';
const NOW = new Date('2026-10-27T06:30:00Z'); // 12:00 IST

function ctx(id: string, o: Partial<HqPnlOutletCtx> = {}): HqPnlOutletCtx {
  return {
    businessId: id,
    name: id.toUpperCase(),
    kind: 'store',
    currency: 'INR',
    coverage: 'covered',
    graceUntil: null,
    link: null,
    timeZone: IST,
    from: '2026-10-01',
    comparisonFrom: '2026-09-01',
    lockedThrough: null,
    ...o,
  };
}

const sum = (
  business_id: string,
  code: string,
  type: string,
  group_code: string,
  debit: number,
  credit: number,
  win: 'cur' | 'cmp' = 'cur',
  name = code,
): HqPnlSumRow => ({
  business_id,
  win,
  code,
  name,
  type,
  group_code,
  debit: String(debit),
  credit: String(credit),
});

const elim = (
  business_id: string,
  from_id: string,
  to_id: string,
  code: string,
  type: string,
  group_code: string,
  debit: number,
  credit: number,
  win: 'cur' | 'cmp' = 'cur',
): HqPnlElimRow => ({
  business_id,
  win,
  from_id,
  to_id,
  code,
  type,
  group_code,
  debit: String(debit),
  credit: String(credit),
});

// The warehouse sells 10,000 to customers and invoices a transfer of 1,100
// (cost 1,000) to the Gujarat store; the store sells 3,000 (cost of those
// goods 2,000) and books the transfer price difference of 100.
const SUMS: HqPnlSumRow[] = [
  sum('wh', 'sales.gst.5', 'income', 'sales', 0, 10_000),
  sum('wh', 'sales.branch_transfer', 'income', 'sales', 0, 1_100),
  sum('wh', 'cogs', 'expense', 'direct_expenses', 7_000, 0),
  sum(
    'wh',
    'expense.cat.a1',
    'expense',
    'indirect_expenses',
    500,
    0,
    'cur',
    'Rent',
  ),
  sum('gj', 'sales.gst.5', 'income', 'sales', 0, 3_000),
  sum('gj', 'cogs', 'expense', 'direct_expenses', 2_000, 0),
  sum('gj', 'branch_transfer_margin', 'expense', 'direct_expenses', 100, 0),
  sum('gj', 'transit_loss', 'expense', 'direct_expenses', 40, 0),
  sum(
    'gj',
    'expense.cat.b7',
    'expense',
    'indirect_expenses',
    300,
    0,
    'cur',
    'rent ',
  ),
];
const ELIMS: HqPnlElimRow[] = [
  elim('wh', 'wh', 'gj', 'sales.branch_transfer', 'income', 'sales', 0, 1_100),
  elim('wh', 'wh', 'gj', 'cogs', 'expense', 'direct_expenses', 1_000, 0),
  elim(
    'gj',
    'wh',
    'gj',
    'branch_transfer_margin',
    'expense',
    'direct_expenses',
    100,
    0,
  ),
];

describe('aggregateHqPnl', () => {
  const run = (o: Partial<Parameters<typeof aggregateHqPnl>[0]> = {}) =>
    aggregateHqPnl({
      outlets: [ctx('wh', { kind: 'warehouse' }), ctx('gj')],
      sums: SUMS,
      elims: ELIMS,
      to: '2026-10-27',
      compare: false,
      money: true,
      ...o,
    });

  it('outlet columns: each outlet’s own P&L', () => {
    const r = run();
    const [wh, gj] = r.outlets;
    expect(wh.totals).toMatchObject({
      revenue: '11100.00',
      costOfSales: '7000.00',
      grossProfit: '4100.00',
      grossMarginPct: 36.9,
      expenses: '500.00',
      netProfit: '3600.00',
    });
    expect(gj.totals).toMatchObject({
      revenue: '3000.00',
      costOfSales: '2140.00',
      grossProfit: '860.00',
      netProfit: '560.00',
    });
  });

  it('brand total: the transfer’s income, its cost and the price difference are eliminated; transit loss stays', () => {
    const [c] = run().currencies;
    expect(c.outletIds).toEqual(['wh', 'gj']);
    const row = (k: string) => c.rows.find((x) => x.key === k);
    expect(row('sales.branch_transfer')).toMatchObject({
      amounts: ['1100.00', '0.00'],
      outletTotal: '1100.00',
      eliminated: '1100.00',
      consolidated: '0.00',
    });
    expect(row('cogs')).toMatchObject({
      amounts: ['7000.00', '2000.00'],
      eliminated: '1000.00',
      consolidated: '8000.00',
    });
    expect(row('branch_transfer_margin').consolidated).toBe('0.00');
    expect(row('transit_loss')).toMatchObject({
      eliminated: '0.00',
      consolidated: '40.00',
    });
    expect(c.outletTotal.netProfit).toBe('4160.00');
    // Revenue −1,100, cost of sales −1,100: net profit unchanged by the eliminations.
    expect(c.eliminations).toMatchObject({
      revenue: '1100.00',
      costOfSales: '1100.00',
      netProfit: '0.00',
    });
    expect(c.consolidated).toMatchObject({
      revenue: '13000.00',
      costOfSales: '8040.00',
      grossProfit: '4960.00',
      grossMarginPct: 38.2,
      netProfit: '4160.00',
    });
  });

  it('expense categories merge by name across outlets', () => {
    const [c] = run().currencies;
    const rent = c.rows.find((x) => x.key === 'expense.cat:rent');
    expect(rent.amounts).toEqual(['500.00', '300.00']);
    expect(rent.consolidated).toBe('800.00');
    expect(rowKey({ code: 'cogs', name: 'Cost' })).toBe('cogs');
  });

  it('a transfer whose other outlet is not a column is not eliminated', () => {
    const r = run({ outlets: [ctx('wh', { kind: 'warehouse' })] });
    const [c] = r.currencies;
    expect(c.eliminations.revenue).toBe('0.00');
    expect(
      c.rows.find((x) => x.key === 'sales.branch_transfer').consolidated,
    ).toBe('1100.00');
    // gj's rows never reach the report.
    expect(
      c.rows.find((x) => x.key === 'branch_transfer_margin'),
    ).toBeUndefined();
  });

  it('currencies are separate blocks, never summed; no elimination across them', () => {
    const r = run({
      outlets: [
        ctx('wh', { kind: 'warehouse' }),
        ctx('gj', { currency: 'AED' }),
      ],
    });
    expect(r.currencies.map((c) => c.currency)).toEqual(['AED', 'INR']);
    const [aed, inr] = r.currencies;
    expect(aed.outletIds).toEqual(['gj']);
    expect(inr.outletIds).toEqual(['wh']);
    expect(aed.consolidated.revenue).toBe('3000.00');
    expect(inr.consolidated.revenue).toBe('11100.00');
    expect(aed.eliminations.costOfSales).toBe('0.00');
    expect(inr.eliminations.revenue).toBe('0.00');
  });

  it('comparison: per outlet and the brand total, with the comparison period’s eliminations', () => {
    const r = run({
      compare: true,
      sums: [
        ...SUMS,
        sum('wh', 'sales.gst.5', 'income', 'sales', 0, 8_000, 'cmp'),
        sum('wh', 'sales.branch_transfer', 'income', 'sales', 0, 500, 'cmp'),
        sum('gj', 'sales.gst.5', 'income', 'sales', 0, 1_000, 'cmp'),
      ],
      elims: [
        ...ELIMS,
        elim(
          'wh',
          'wh',
          'gj',
          'sales.branch_transfer',
          'income',
          'sales',
          0,
          500,
          'cmp',
        ),
      ],
    });
    expect(r.outlets[0].comparison?.revenue).toBe('8500.00');
    const [c] = r.currencies;
    expect(c.comparison?.revenue).toBe('9000.00');
    expect(
      c.rows.find((x) => x.key === 'sales.branch_transfer').comparison,
    ).toBe('0.00');
    expect(c.rows.find((x) => x.key === 'cogs').comparison).toBe('0.00');
  });

  it('without revenue visibility: names, clip and lock only', () => {
    const r = run({ money: false });
    expect(r.currencies).toEqual([]);
    expect(
      r.outlets.every((o) => o.totals === null && o.comparison === null),
    ).toBe(true);
  });

  it('the lock marker: locked when the whole period is on or before the lock', () => {
    const r = run({
      outlets: [
        ctx('wh', { lockedThrough: '2026-10-31' }),
        ctx('gj', { lockedThrough: '2026-09-30' }),
      ],
    });
    expect(r.outlets.map((o) => [o.lockedThrough, o.locked])).toEqual([
      ['2026-10-31', true],
      ['2026-09-30', false],
    ]);
  });

  it('a stray row for an outlet outside the report is ignored', () => {
    const r = run({
      sums: [...SUMS, sum('xx', 'sales.gst.5', 'income', 'sales', 0, 99)],
    });
    expect(r.currencies[0].consolidated.revenue).toBe('13000.00');
  });
});

describe('short pieces on an invoice transfer stay a brand loss', () => {
  // 10 sent at cost 100 (1,000), transfer price 110 (1,100), 1 short: the
  // credit note takes back 110; the destination took in 900 of stock and
  // books a price difference of 1,100 − 110 − 900 = 90.
  const sums = [
    sum('wh', 'sales.branch_transfer', 'income', 'sales', 0, 1_100),
    sum('wh', 'sales_returns.branch_transfer', 'income', 'sales', 110, 0),
    sum('wh', 'cogs', 'expense', 'direct_expenses', 1_000, 0),
    sum('gj', 'branch_transfer_margin', 'expense', 'direct_expenses', 90, 0),
  ];
  const elims = [
    elim(
      'wh',
      'wh',
      'gj',
      'sales.branch_transfer',
      'income',
      'sales',
      0,
      1_100,
    ),
    elim(
      'wh',
      'wh',
      'gj',
      'sales_returns.branch_transfer',
      'income',
      'sales',
      110,
      0,
    ),
    elim('wh', 'wh', 'gj', 'cogs', 'expense', 'direct_expenses', 1_000, 0),
    elim(
      'gj',
      'wh',
      'gj',
      'branch_transfer_margin',
      'expense',
      'direct_expenses',
      90,
      0,
    ),
  ];
  // The service's keep-back row: the short piece's cost, from the credit note's day.
  const keepBack = elim(
    'wh',
    'wh',
    'gj',
    'cogs',
    'expense',
    'direct_expenses',
    0,
    100,
  );
  const run = (e: HqPnlElimRow[]) =>
    aggregateHqPnl({
      outlets: [ctx('wh'), ctx('gj')],
      sums,
      elims: e,
      to: '2026-10-27',
      compare: false,
      money: true,
    }).currencies[0];

  it('the outlets lose the piece at cost (−100); the brand total keeps that loss', () => {
    const c = run([...elims, keepBack]);
    expect(c.outletTotal.netProfit).toBe('-100.00');
    expect(c.eliminations).toMatchObject({
      revenue: '990.00',
      costOfSales: '990.00',
      netProfit: '0.00',
    });
    expect(c.consolidated).toMatchObject({
      revenue: '0.00',
      costOfSales: '100.00',
      netProfit: '-100.00',
    });
  });

  it('without the keep-back the brand would wrongly show 0', () => {
    expect(run(elims).consolidated.netProfit).toBe('0.00');
  });
});

describe('placeInWindows', () => {
  const day = (
    business_id: string,
    date: string,
    credit: number,
    currency = 'INR',
  ) => ({
    business_id,
    currency,
    entry_date: new Date(`${date}T00:00:00Z`),
    code: 'sales.gst.5',
    name: 'Sales',
    type: 'income',
    group_code: 'sales',
    debit: '0',
    credit: String(credit),
  });
  const windows = [
    {
      businessId: 'a',
      win: 'cur' as const,
      currency: 'INR',
      from: '2026-10-06',
      to: '2026-10-27',
    },
    {
      businessId: 'a',
      win: 'cmp' as const,
      currency: 'INR',
      from: '2026-09-06',
      to: '2026-09-27',
    },
    {
      businessId: 'b',
      win: 'cur' as const,
      currency: 'AED',
      from: '2026-10-01',
      to: '2026-10-27',
    },
  ];

  it('adds each window’s days per head; days outside, other currencies and outlets drop', () => {
    const rows = placeInWindows(
      [
        day('a', '2026-10-05', 1), // before a's clipped start
        day('a', '2026-10-06', 10),
        day('a', '2026-10-27', 20),
        day('a', '2026-09-10', 5),
        day('a', '2026-09-30', 7), // between the windows
        day('a', '2026-10-10', 99, 'USD'), // another currency
        day('b', '2026-10-02', 3, 'AED'),
        day('x', '2026-10-10', 1000), // not in the report
      ],
      windows,
    );
    const by = new Map(
      rows.map((r) => [`${r.business_id}:${r.win}`, Number(String(r.credit))]),
    );
    expect(by).toEqual(
      new Map([
        ['a:cur', 30],
        ['a:cmp', 5],
        ['b:cur', 3],
      ]),
    );
  });

  const pairWindows = [
    ...windows.slice(0, 2),
    {
      businessId: 'b',
      win: 'cur' as const,
      currency: 'INR',
      from: '2026-10-01',
      to: '2026-10-27',
    },
    // c joined on 12 October: its window starts then.
    {
      businessId: 'c',
      win: 'cur' as const,
      currency: 'INR',
      from: '2026-10-12',
      to: '2026-10-27',
    },
  ];
  const e = (to_id: string, date: string, credit: number) => ({
    ...day('a', date, credit),
    from_id: 'a',
    to_id,
  });

  it('keeps transfer pairs apart', () => {
    const rows = placeInWindows<HqPnlElimRow>(
      [
        e('b', '2026-10-10', 1),
        e('c', '2026-10-20', 2),
        e('b', '2026-10-10', 3),
      ],
      pairWindows,
    );
    expect(rows.map((r) => [r.to_id, Number(String(r.credit))]).sort()).toEqual(
      [
        ['b', 4],
        ['c', 2],
      ],
    );
  });

  it('a transfer dated outside the other outlet’s window is not eliminated', () => {
    const rows = placeInWindows<HqPnlElimRow>(
      [
        e('c', '2026-10-10', 5), // before c joined: a sale to outside then
        e('c', '2026-10-15', 7),
        e('x', '2026-10-15', 9), // x is not in the report
        e('b', '2026-09-10', 11), // a's comparison window, but b has none
      ],
      pairWindows,
    );
    expect(rows.map((r) => [r.to_id, r.win, Number(String(r.credit))])).toEqual(
      [['c', 'cur', 7]],
    );
  });
});

describe('join clipping by whole books days', () => {
  it('the join day counts only when the outlet joined at its start', () => {
    // 00:00 IST on 5 Oct = 18:30Z on 4 Oct.
    expect(firstBooksDay(new Date('2026-10-04T18:30:00Z'), IST)).toBe(
      '2026-10-05',
    );
    expect(firstBooksDay(new Date('2026-10-05T06:00:00Z'), IST)).toBe(
      '2026-10-06',
    );
  });
  it('clips the period, or reads nothing when it ends first', () => {
    expect(clipFrom('2026-10-01', '2026-10-31', '2026-10-06')).toBe(
      '2026-10-06',
    );
    expect(clipFrom('2026-10-10', '2026-10-31', '2026-10-06')).toBe(
      '2026-10-10',
    );
    expect(clipFrom('2026-09-01', '2026-09-30', '2026-10-06')).toBeNull();
  });
});

describe('hqPnlCsv', () => {
  it('one block per currency: outlet columns, outlets total, eliminated, brand total', () => {
    const r = aggregateHqPnl({
      outlets: [
        ctx('wh', { name: 'DC, Bhiwandi' }),
        ctx('gj', { name: '=Surat' }),
      ],
      sums: SUMS,
      elims: ELIMS,
      to: '2026-10-27',
      compare: false,
      money: true,
    });
    const csv = hqPnlCsv({
      from: '2026-10-01',
      to: '2026-10-27',
      comparisonFrom: null,
      comparisonTo: null,
      outlets: r.outlets,
      currencies: r.currencies,
    }).split('\n');
    expect(csv[0]).toBe(
      `Section,Account code,Account,Currency,"DC, Bhiwandi",'=Surat,Outlets total,Eliminated (inter-branch),Brand total 2026-10-01 to 2026-10-27`,
    );
    expect(csv).toContain(
      'Revenue,sales.branch_transfer,sales.branch_transfer,INR,1100.00,0.00,1100.00,1100.00,0.00',
    );
    expect(csv).toContain(
      'Result,,Gross profit,INR,4100.00,860.00,4960.00,0.00,4960.00',
    );
    expect(csv[csv.length - 1]).toBe(
      'Result,,Net profit,INR,3600.00,560.00,4160.00,0.00,4160.00',
    );
  });
});

describe('HQ outlet column = the outlet’s own Books P&L', () => {
  it('the same journal sums give the same figures through both paths', async () => {
    const rows = SUMS.filter((r) => r.business_id === 'gj').map((r) => ({
      id: r.code,
      code: r.code,
      name: r.name,
      type: r.type,
      group_code: r.group_code,
      debit: r.debit,
      credit: r.credit,
    }));
    const prisma: any = {
      business: {
        findUnique: jest.fn(async () => ({ currency: 'INR', timezone: IST })),
      },
      ledgerPeriodLock: { findUnique: jest.fn(async () => null) },
      $queryRaw: jest.fn(async () => rows),
    };
    const own = await new LedgerService(prisma).profitAndLoss('gj', {
      from: '2026-10-01',
      to: '2026-10-27',
    });
    const hq = aggregateHqPnl({
      outlets: [ctx('gj')],
      sums: SUMS,
      elims: [],
      to: '2026-10-27',
      compare: false,
      money: true,
    }).outlets[0].totals;
    expect(Number(hq.revenue)).toBe(own.totals.revenue);
    expect(Number(hq.costOfSales)).toBe(own.totals.costOfSales);
    expect(Number(hq.grossProfit)).toBe(own.totals.grossProfit);
    expect(hq.grossMarginPct).toBe(own.totals.grossMarginPct);
    expect(Number(hq.netProfit)).toBe(own.netProfit);
    expect(Number(hq.totalIncome)).toBe(own.totalIncome);
    expect(Number(hq.totalExpenses)).toBe(own.totalExpenses);
  });
});

// ── Tenant scope through the service ────────────────────────────────────

type Raw = { text: string; values: unknown[] };
const sqlOf = (args: unknown[]): Raw => {
  const [first] = args as [{ sql: string; values: unknown[] }];
  return { text: first.sql, values: first.values };
};
const bound = (calls: Raw[]) =>
  calls.flatMap((c) => c.values.flatMap((v) => (Array.isArray(v) ? v : [v])));

const OUTLETS = [
  { id: 'b-and', name: 'Andheri', relation: 'company', hqAccess: 'manager' },
  {
    id: 'b-wh',
    name: 'DC',
    relation: 'company',
    hqAccess: 'manager',
    kind: 'warehouse',
  },
  { id: 'b-pune', name: 'Pune', relation: 'franchisee', hqAccess: 'console' },
  { id: 'b-unc', name: 'Uncovered', relation: 'company', hqAccess: 'manager' },
];

function makeService(
  opts: {
    areaOutlets?: string[];
    role?: string;
    joinedAt?: Date;
    createdAt?: Date;
  } = {},
) {
  const calls: Raw[] = [];
  const businesses = OUTLETS.map((o) => ({
    id: o.id,
    name: o.name,
    slug: o.id,
    type: 'retail',
    status: 'active',
    businessKind: o.kind ?? 'store',
    currency: 'INR',
    timezone: IST,
    franchiseRelation: o.relation,
    hqAccess: o.hqAccess,
    franchiseJoinedAt: opts.joinedAt ?? new Date('2026-01-01T00:00:00Z'),
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  }));
  const prisma: any = {
    franchise: { findUnique: jest.fn(async () => ({ status: 'active' })) },
    franchiseUser: {
      findFirst: jest.fn(async () => ({
        id: 'fu',
        role: opts.role ?? 'franchise_owner',
      })),
    },
    franchiseUserOutlet: {
      findMany: jest.fn(async () =>
        (opts.areaOutlets ?? []).map((businessId) => ({ businessId })),
      ),
    },
    business: {
      findMany: jest.fn(async ({ where }: any) =>
        businesses.filter((b) => !where.id?.in || where.id.in.includes(b.id)),
      ),
    },
    businessUser: { findMany: jest.fn(async () => []) },
    ledgerPeriodLock: {
      findMany: jest.fn(async ({ where }: any) =>
        where.businessId.in.includes('b-and')
          ? [
              {
                businessId: 'b-and',
                lockedThrough: new Date('2026-09-30T00:00:00Z'),
              },
            ]
          : [],
      ),
    },
    auditLog: { create: jest.fn(async () => ({ id: 'a' })) },
    $queryRaw: jest.fn(async (...args: unknown[]) => {
      calls.push(sqlOf(args));
      return [];
    }),
  };
  return { service: new HqPnlService(prisma), prisma, calls };
}

beforeEach(() => {
  (outletCoverage as jest.Mock).mockReset();
  (outletCoverage as jest.Mock).mockImplementation(
    async (_p, ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { state: id === 'b-unc' ? 'uncovered' : 'covered', graceUntil: null },
        ]),
      ),
  );
});

describe('HqPnlService tenant scope', () => {
  it('reads only reportable, non-console outlets, each statement filtered to their ids', async () => {
    const { service, calls, prisma } = makeService();
    const out = await service.profitAndLoss(
      'f',
      'u',
      { compare: 'previous' },
      NOW,
    );
    expect(calls).toHaveLength(2);
    const ids = bound(calls);
    expect(ids).toEqual(expect.arrayContaining(['b-and', 'b-wh']));
    expect(ids).not.toContain('b-pune');
    expect(ids).not.toContain('b-unc');
    for (const c of calls) expect(c.text).toMatch(/business_id = ANY\(/);
    expect(out.outlets.map((o) => o.businessId)).toEqual(['b-and', 'b-wh']);
    expect(out.consoleOnly).toEqual([{ businessId: 'b-pune', name: 'Pune' }]);
    expect(out.notCovered).toEqual([
      { businessId: 'b-unc', name: 'Uncovered' },
    ]);
    expect(
      prisma.ledgerPeriodLock.findMany.mock.calls[0][0].where.businessId.in,
    ).toEqual(['b-and', 'b-wh']);
    // Defaults: this month to today on the outlets' clock; previous = September to the 27th.
    expect([out.from, out.to, out.comparisonFrom, out.comparisonTo]).toEqual([
      '2026-10-01',
      '2026-10-27',
      '2026-09-01',
      '2026-09-27',
    ]);
    expect(out.outlets[0]).toMatchObject({
      lockedThrough: '2026-09-30',
      locked: false,
    });
  });

  it('an area manager reads only its outlets, and a forged id reads nothing', async () => {
    const { service, calls } = makeService({
      role: 'area_manager',
      areaOutlets: ['b-and'],
    });
    const out = await service.profitAndLoss('f', 'u', {}, NOW);
    expect(out.outlets.map((o) => o.businessId)).toEqual(['b-and']);
    expect(bound(calls)).not.toContain('b-wh');
    calls.length = 0;
    const forged = await service.profitAndLoss(
      'f',
      'u',
      { businessId: 'b-wh' },
      NOW,
    );
    expect(forged.outlets).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('outlets that joined after the period are named with no window read', async () => {
    const { service, calls } = makeService({
      joinedAt: new Date('2026-10-20T06:00:00Z'),
    });
    const out = await service.profitAndLoss(
      'f',
      'u',
      { from: '2026-09-01', to: '2026-09-30' },
      NOW,
    );
    expect(calls).toHaveLength(0);
    expect(out.outlets.every((o) => o.from === null)).toBe(true);
    const oct = await service.profitAndLoss('f', 'u', {}, NOW);
    expect(oct.outlets.every((o) => o.from === '2026-10-21')).toBe(true);
  });

  it('CQ-25: names an outlet that sold before it joined, figures unchanged', async () => {
    const joinedAt = new Date('2026-10-20T06:00:00Z');
    const plain = makeService({ joinedAt });
    const older = makeService({
      joinedAt,
      createdAt: new Date('2025-04-01T00:00:00Z'),
    });
    const a = await plain.service.profitAndLoss('f', 'u', {}, NOW);
    const b = await older.service.profitAndLoss('f', 'u', {}, NOW);
    // Same windows, same statements: the note never changes what is counted.
    expect(older.calls).toEqual(plain.calls);
    const { countingFrom: noteA, ...restA } = a;
    const { countingFrom: noteB, ...restB } = b;
    expect(restB).toEqual(restA);
    expect(b.outlets.every((o) => o.from === '2026-10-21')).toBe(true);
    // Created as it joined: nothing to say. Older: named, first whole day.
    expect(noteA).toEqual([]);
    expect(noteB.map((n) => [n.businessId, n.from, n.clip])).toEqual([
      ['b-and', '2026-10-21', 'books'],
      ['b-wh', '2026-10-21', 'books'],
    ]);
    // Console-only franchisees and uncovered outlets get no figures, no note.
    expect(noteB.map((n) => n.businessId)).not.toContain('b-pune');
    // A period that ends before the join: not counted at all, no note.
    const sept = await older.service.profitAndLoss(
      'f',
      'u',
      { from: '2026-09-01', to: '2026-09-30' },
      NOW,
    );
    expect(sept.countingFrom).toEqual([]);
  });

  it('refuses a bad range: half given, reversed, over 366 days', async () => {
    const { service } = makeService();
    for (const q of [
      { from: '2026-10-01' },
      { from: '2026-10-05', to: '2026-10-01' },
      { from: '2025-01-01', to: '2026-10-01' },
      { from: '2026-02-30', to: '2026-03-01' },
    ]) {
      await expect(
        service.profitAndLoss('f', 'u', q, NOW),
      ).rejects.toMatchObject({
        response: { code: 'LEDGER_RANGE_INVALID' },
      });
    }
  });

  it('the export is audited at each outlet in it, never the rows', async () => {
    const { service, prisma } = makeService();
    const report = await service.profitAndLoss('f', 'u', {}, NOW);
    await service.recordExport(report, { userId: 'u', format: 'csv', rows: 3 });
    const rows = prisma.auditLog.create.mock.calls.map((c: any) => c[0].data);
    expect(rows.map((r: any) => r.businessId)).toEqual(['b-and', 'b-wh']);
    expect(rows[0]).toMatchObject({
      action: 'finance.hq_profit_and_loss.export',
      details: {
        kind: 'hq_profit_and_loss',
        from: '2026-10-01',
        to: '2026-10-27',
        rows: 3,
      },
    });
  });
});
