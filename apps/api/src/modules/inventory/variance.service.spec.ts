// The variance report and the wastage log (inventory-brief §5.5, §5.6, §9.5,
// D19, D21). The SQL aggregates are stood in for by a reducer over a seeded
// ledger that applies the same FILTERs, with the window read from the query's
// own Date parameters, so the specs prove what the service does with them:
// the default range, the totals equalling the rows (items, categories,
// weeks), the role gate, and the cost shape for STAFF. "% of sales" runs on
// the real shared reporting library (`salesFigures`): its one aggregate is
// answered with a canned invoices/credit-notes row, so the spec proves the
// figure is M4 taxable net sales, not gross and not tax-inclusive net.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { VarianceService } from './variance.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const TZ = 'Asia/Kolkata';
const NOW = new Date('2026-10-09T10:00:00Z');
const ist = (s: string) => new Date(`${s}+05:30`);

interface LedgerRow {
  inventoryItemId: string;
  kind: string;
  qtyBase: string;
  value: string;
  performedAt: Date;
}
const r = (
  inventoryItemId: string,
  kind: string,
  qtyBase: string,
  value: string,
  when: string,
): LedgerRow => ({
  inventoryItemId,
  kind,
  qtyBase,
  value,
  performedAt: ist(when),
});

// Counts posted 30 Sep and 7 Oct (IST): the default range is 1–7 Oct.
const COUNTS = [
  { id: 'c2', number: 2, postedAt: ist('2026-10-07T20:00:00') },
  { id: 'c1', number: 1, postedAt: ist('2026-09-30T20:00:00') },
];
const LEDGER: LedgerRow[] = [
  // Before the window: ignored.
  r('paneer', 'sale', '-400', '-152.00', '2026-09-29T13:00:00'),
  r('paneer', 'sale', '-1000', '-380.00', '2026-10-02T13:00:00'),
  r('paneer', 'sale', '-500', '-190.00', '2026-10-05T13:00:00'),
  r('paneer', 'count_variance', '-220', '-81.84', '2026-10-07T20:00:00'),
  // After the window: "since end", not in the figures.
  r('paneer', 'sale', '-100', '-38.00', '2026-10-09T13:00:00'),
  r('onion', 'sale', '-2000', '-80.00', '2026-10-03T13:00:00'),
  r('onion', 'waste', '-100', '-4.00', '2026-10-04T11:00:00'),
  r('onion', 'count_variance', '-350', '-14.00', '2026-10-07T20:00:00'),
  r('rice', 'receive', '5000', '300.00', '2026-10-02T09:00:00'),
  r('rice', 'sale', '-1000', '-60.00', '2026-10-06T13:00:00'),
  r('rice', 'sale_reversal', '100', '6.00', '2026-10-06T14:00:00'),
];
const ITEMS = [
  { id: 'paneer', name: 'Paneer', category: 'dairy', stock: '3180' },
  { id: 'onion', name: 'Onion', category: 'vegetables', stock: '7000' },
  { id: 'rice', name: 'Rice', category: 'raw_materials', stock: '20000' },
].map((i) => ({
  id: i.id,
  name: i.name,
  category: i.category,
  baseUnit: 'g',
  displayUnit: 'kg',
  isActive: true,
  stockBase: D(i.stock),
}));

const IN_KINDS = ['receive', 'add', 'return_restock', 'production_in'];
const OTHER_KINDS = ['remove', 'adjust', 'production_out'];

/** The item aggregate query, over the seeded ledger. */
function aggregate(start: Date, end: Date) {
  const by = new Map<string, LedgerRow[]>();
  for (const row of LEDGER.filter((x) => x.performedAt >= start)) {
    by.set(row.inventoryItemId, [...(by.get(row.inventoryItemId) ?? []), row]);
  }
  const sum = (
    rows: LedgerRow[],
    f: (x: LedgerRow) => boolean,
    k: 'qtyBase' | 'value',
  ) => {
    const hit = rows.filter(f);
    return hit.length ? hit.reduce((s, x) => s.add(D(x[k])), D(0)) : null;
  };
  return [...by.entries()].map(([id, rows]) => {
    const pre = (kinds: string[]) => (x: LedgerRow) =>
      x.performedAt < end && kinds.includes(x.kind);
    return {
      id,
      sales_qty: sum(rows, pre(['sale', 'sale_reversal']), 'qtyBase'),
      sales_value: sum(rows, pre(['sale', 'sale_reversal']), 'value'),
      waste_qty: sum(rows, pre(['waste']), 'qtyBase'),
      waste_value: sum(rows, pre(['waste']), 'value'),
      in_qty: sum(rows, pre(IN_KINDS), 'qtyBase'),
      other_qty: sum(rows, pre(OTHER_KINDS), 'qtyBase'),
      variance_qty: sum(rows, pre(['count_variance']), 'qtyBase'),
      variance_value: sum(rows, pre(['count_variance']), 'value'),
      since_start: sum(rows, () => true, 'qtyBase'),
      since_end: sum(rows, (x) => x.performedAt >= end, 'qtyBase'),
    };
  });
}

/** The per-day query (business time zone). */
function daily(start: Date, end: Date) {
  const days = new Map<string, { t: Prisma.Decimal; v: Prisma.Decimal }>();
  for (const x of LEDGER) {
    if (x.performedAt < start || x.performedAt >= end) continue;
    if (!['sale', 'sale_reversal', 'count_variance'].includes(x.kind)) continue;
    const day = formatDateOnlyInTz(x.performedAt, TZ);
    const acc = days.get(day) ?? { t: D(0), v: D(0) };
    if (x.kind === 'count_variance') acc.v = acc.v.add(D(x.value));
    else acc.t = acc.t.sub(D(x.value));
    days.set(day, acc);
  }
  return [...days.entries()]
    .sort()
    .map(([day, a]) => ({ day, theoretical: a.t, variance: a.v }));
}

/**
 * The window's invoices and credit notes, as `salesAggSql` returns them
 * (numeric strings). Gross 11,800 incl. 1,800 tax; one credit note of 590
 * (500 taxable + 90 tax). Taxable net sales (M4) = 10,500 − 500 = 10,000;
 * tax-inclusive net sales (M1) would be 11,210 and gross 11,800 — either
 * of those in `netSales` means the wrong definition was used.
 */
const SALES_ROW = {
  k: '',
  bills: 5,
  gross: '11800.00',
  tax: '1800.00',
  taxable: '10500.00',
  discount: '0',
  service_charge: '0',
  notes: 1,
  cn_value: '590.00',
  cn_tax: '90.00',
  cn_taxable: '500.00',
};

function makeMocks(opts: { posted?: typeof COUNTS } = {}) {
  const posted = opts.posted ?? COUNTS;
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        timezone: TZ,
        currency: 'INR',
        enabledFeatures: ['inventory'],
        settings: { inventory: { varianceTargetPct: 3 } },
      }),
    },
    stockCount: {
      findMany: jest.fn(async (args: any) =>
        args.take === 2 ? posted.slice(0, 2) : [...posted].reverse(),
      ),
    },
    stockCountLine: {
      findMany: jest.fn().mockResolvedValue([
        { inventoryItemId: 'paneer', withinTolerance: false, countId: 'c2' },
        { inventoryItemId: 'onion', withinTolerance: true, countId: 'c2' },
      ]),
    },
    inventoryItem: {
      findMany: jest.fn(async ({ where }: any) =>
        ITEMS.filter(
          (i) =>
            where.id.in.includes(i.id) &&
            (!where.category || i.category === where.category),
        ),
      ),
    },
    // Called as a tagged template (strings, ...values) or with a Prisma.Sql.
    $queryRaw: jest.fn(async (first: any, ...rest: unknown[]) => {
      const strings: readonly string[] = Array.isArray(first)
        ? first
        : first.strings;
      const values: unknown[] = Array.isArray(first) ? rest : first.values;
      // Nested Prisma.sql fragments carry their own values.
      const flat = values.flatMap((v: any) =>
        v && Array.isArray(v.strings) && Array.isArray(v.values)
          ? (v.values as unknown[])
          : [v],
      );
      const sql = strings.join('?');
      queries.push({ sql, values: flat });
      const dates = flat.filter((v): v is Date => v instanceof Date);
      const [a, b] = [dates[0], dates[dates.length - 1]];
      const start = a < b ? a : b;
      const end = a < b ? b : a;
      // The shared sales aggregate (`salesAggSql`), then its excluded-rows twin.
      if (sql.includes('WITH inv AS')) return [SALES_ROW];
      if (sql.includes('array_agg(DISTINCT x.currency)')) {
        return [{ count: 0, currencies: [] }];
      }
      if (sql.includes('since_start')) return aggregate(start, end);
      if (sql.includes('AS day')) return daily(start, end);
      if (sql.includes('no_recipe')) {
        return [{ total: D('2000'), no_recipe: D('200') }];
      }
      if (sql.includes('menu_item_id')) {
        return [{ menu_item_id: 'm-x', name: null, sales: D('200') }];
      }
      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    }),
  };
  const service = new VarianceService(prisma as any);
  return { service, prisma, queries };
}

const sumOf = (vals: string[]) =>
  vals.reduce((s, v) => s.add(D(v)), D(0)).toFixed(2);

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });
});
afterEach(() => jest.useRealTimers());

describe('VarianceService.report', () => {
  it('STAFF → 403 ROLE_REQUIRED before anything is read', async () => {
    const m = makeMocks();
    await expect(
      m.service.report('r-1', {}, USER_ROLES.STAFF),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    await expect(m.service.report('r-1', {}, null)).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
    expect(m.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(m.prisma.restaurant.findUnique).not.toHaveBeenCalled();
  });

  it('the accountant may read it', async () => {
    const m = makeMocks();
    await expect(
      m.service.report('r-1', {}, USER_ROLES.ACCOUNTANT),
    ).resolves.toBeDefined();
  });

  it('no dates: the range runs between the last two posted counts (since_last_count, exact)', async () => {
    const m = makeMocks();
    const rep = await m.service.report('r-1', {}, USER_ROLES.MANAGER);
    expect(rep.range).toEqual({
      from: '2026-10-01',
      to: '2026-10-07',
      timeZone: TZ,
      preset: 'since_last_count',
      exact: true,
    });
    expect(m.prisma.stockCount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'r-1',
          status: 'posted',
          postedAt: { not: null },
        },
        orderBy: { postedAt: 'desc' },
        take: 2,
      }),
    );
    // Sales are read over the same window, on IST business days, in the
    // business currency.
    const sales = m.queries.find((q) => q.sql.includes('WITH inv AS'));
    expect(sales).toBeDefined();
    const dates = sales.values.filter((v): v is Date => v instanceof Date);
    expect(dates.map((d) => d.toISOString())).toEqual(
      expect.arrayContaining([
        ist('2026-10-01T00:00:00').toISOString(),
        ist('2026-10-08T00:00:00').toISOString(),
      ]),
    );
    expect(new Set(dates.map((d) => d.toISOString())).size).toBe(2);
    expect(sales.values).toEqual(expect.arrayContaining(['r-1', 'INR']));
    expect(rep.counts.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('at most one posted count: the last 7 days', async () => {
    const m = makeMocks({ posted: [COUNTS[0]] });
    const rep = await m.service.report('r-1', {}, USER_ROLES.MANAGER);
    expect(rep.range).toMatchObject({
      from: '2026-10-03',
      to: '2026-10-09',
      preset: 'last_7_days',
    });
  });

  it('every total equals the sum of its rows: items, categories and weeks', async () => {
    const m = makeMocks();
    const rep = await m.service.report('r-1', {}, USER_ROLES.MANAGER);

    expect(rep.figures).toMatchObject({
      // −81.84 − 14.00
      varianceValue: '-95.84',
      // 380 + 190 + 80 + 60 − 6
      theoreticalCost: '704.00',
      actualCost: '799.84',
      wasteValue: '4.00',
      // M4 taxable net sales (10,500 − 500), not 11,210 or 11,800.
      netSales: '10000.00',
      variancePctOfSales: '-0.96',
      varianceTargetPct: 3,
      withinTarget: true,
      lineSales: '2000.00',
      salesWithoutRecipe: '200.00',
      recipeCoveragePct: '90.0',
    });
    expect(sumOf(rep.items.map((i) => i.varianceValue))).toBe('-95.84');
    expect(sumOf(rep.byCategory.map((c) => c.varianceValue))).toBe('-95.84');
    expect(sumOf(rep.byCategory.map((c) => c.theoreticalCost))).toBe('704.00');
    expect(sumOf(rep.weekly.map((w) => w.varianceValue))).toBe('-95.84');
    expect(sumOf(rep.weekly.map((w) => w.theoreticalCost))).toBe('704.00');
    expect(sumOf(rep.weekly.map((w) => w.actualCost))).toBe('799.84');

    // Weeks from Monday (D21): 28 Sep (1–4 Oct) and 5 Oct (5–7 Oct).
    expect(rep.weekly).toEqual([
      {
        weekStart: '2026-09-28',
        theoreticalCost: '460.00',
        actualCost: '460.00',
        varianceValue: '0.00',
      },
      {
        weekStart: '2026-10-05',
        theoreticalCost: '244.00',
        actualCost: '339.84',
        varianceValue: '-95.84',
      },
    ]);
    expect(rep.byCategory).toEqual([
      {
        category: 'dairy',
        varianceValue: '-81.84',
        theoreticalCost: '570.00',
        pctOfUsage: '-14.4',
      },
      {
        category: 'vegetables',
        varianceValue: '-14.00',
        theoreticalCost: '80.00',
        pctOfUsage: '-17.5',
      },
      {
        category: 'raw_materials',
        varianceValue: '0.00',
        theoreticalCost: '54.00',
        pctOfUsage: '0.0',
      },
    ]);
    expect(rep.noRecipe).toEqual([
      { menuItemId: 'm-x', name: 'Unnamed item', sales: '200.00' },
    ]);
  });

  it('item rows: opening, movements, expected and counted from the ledger; biggest |variance| first', async () => {
    const m = makeMocks();
    const rep = await m.service.report('r-1', {}, USER_ROLES.MANAGER);
    expect(rep.items.map((i) => i.inventoryItemId)).toEqual([
      'paneer',
      'onion',
      'rice',
    ]);
    expect(rep.itemsTotal).toBe(3);
    expect(rep.items[0]).toMatchObject({
      // 3,180 now + 1,000 + 500 + 220 + 100 since the start.
      openingBase: '5000.000',
      salesBase: '1500.000',
      wasteBase: '0.000',
      receivedBase: '0.000',
      // Closing = now − what moved after the end (the 100 g sale).
      countedBase: '3280.000',
      expectedBase: '3500.000',
      varianceBase: '-220.000',
      varianceValue: '-81.84',
      pctOfUsage: '-14.7',
      status: 'outside',
    });
    expect(rep.items[1]).toMatchObject({
      wasteBase: '100.000',
      status: 'within',
    });
    expect(rep.items[2]).toMatchObject({
      receivedBase: '5000.000',
      salesBase: '900.000',
      countedBase: null,
      status: 'not_counted',
    });
  });

  it('every query is scoped to the business', async () => {
    const m = makeMocks();
    await m.service.report('r-1', {}, USER_ROLES.MANAGER);
    for (const q of m.queries) expect(q.values).toContain('r-1');
    expect(m.prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: 'r-1' }),
      }),
    );
  });
});

describe('VarianceService.wastage', () => {
  function wasteMocks() {
    const row = (
      id: string,
      reasonCode: string | null,
      qtyBase: string,
      value: string,
      orderId: string | null = null,
    ) => ({
      id,
      inventoryItemId: 'paneer',
      inventoryItem: { name: 'Paneer', baseUnit: 'g', displayUnit: 'kg' },
      qtyBase: D(qtyBase),
      value: D(value),
      reasonCode,
      reason: 'dropped tray',
      sourceType: orderId ? 'order_line' : 'manual',
      orderId,
      performedBy: 'Sam',
      performedAt: ist('2026-10-06T12:00:00'),
    });
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({ timezone: TZ }),
      },
      stockTransaction: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            row('w1', 'spoiled', '-1000', '-500.00'),
            row('w2', 'void_after_prep', '-120', '-45.60', 'o-1'),
          ]),
        count: jest.fn().mockResolvedValue(6),
        groupBy: jest.fn().mockResolvedValue([
          {
            reasonCode: 'spoiled',
            _count: { _all: 1 },
            _sum: { value: D('-500') },
          },
          {
            reasonCode: 'void_after_prep',
            _count: { _all: 3 },
            _sum: { value: D('-90') },
          },
          { reasonCode: null, _count: { _all: 2 }, _sum: { value: D('-40') } },
        ]),
      },
      order: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'o-1', orderNumber: 'ORD-1', dailyNumber: 17 },
          ]),
      },
    };
    return { prisma, service: new VarianceService(prisma as any) };
  }
  const q = { limit: 50, offset: 0 };

  it('STAFF (no cost): no value fields, byReason ordered by count', async () => {
    const m = wasteMocks();
    const rep = await m.service.wastage('r-1', q, false);
    expect(rep).not.toHaveProperty('totalValue');
    for (const row of rep.rows) expect(row).not.toHaveProperty('value');
    expect(rep.byReason).toEqual([
      { reasonCode: 'void_after_prep', count: 3 },
      { reasonCode: 'other', count: 2 },
      { reasonCode: 'spoiled', count: 1 },
    ]);
  });

  it('cost roles: values, total = Σ reasons, byReason ordered by value', async () => {
    const m = wasteMocks();
    const rep = await m.service.wastage('r-1', q, true);
    expect(rep.byReason.map((g) => [g.reasonCode, g.value])).toEqual([
      ['spoiled', '500.00'],
      ['void_after_prep', '90.00'],
      ['other', '40.00'],
    ]);
    expect(rep.totalValue).toBe('630.00');
    expect(rep.rows[0]).toMatchObject({ qtyBase: '1000.000', value: '500.00' });
  });

  it('rows: the order shows its daily number; manual waste keeps its note; default range this week, tenant scoped', async () => {
    const m = wasteMocks();
    const rep = await m.service.wastage('r-1', q, false);
    expect(rep.rows[0]).toMatchObject({
      note: 'dropped tray',
      orderNumber: null,
    });
    expect(rep.rows[1]).toMatchObject({
      note: null,
      orderId: 'o-1',
      orderNumber: '17',
    });
    expect(rep.range).toMatchObject({
      from: '2026-10-05',
      to: '2026-10-09',
      preset: 'this_week',
    });
    expect(m.prisma.stockTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: 'r-1', kind: 'waste' }),
      }),
    );
    expect(m.prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'r-1', id: { in: ['o-1'] } },
      }),
    );
  });
});
