/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return { ...actual, outletCoverage: jest.fn() };
});
jest.mock('src/lib/reporting', () => {
  const actual: Record<string, unknown> =
    jest.requireActual('src/lib/reporting');
  return { ...actual, rollupPlan: jest.fn(), rolledSalesByDay: jest.fn() };
});

import { outletCoverage } from 'src/lib/billing';
import { rollupPlan, rolledSalesByDay } from 'src/lib/reporting';
import {
  HqReportingService,
  currencyTotals,
  rowDisplayUnit,
} from './hq-reporting.service';

/**
 * RX-37 HQ reporting (franchise-plan F5) over a hand-built Prisma: tenant
 * scope (hqScope: area managers, caller ids, coverage), per-currency money,
 * WAC stock values and in-transit rows, the trend buckets and the top items.
 */

const NOW = new Date('2026-10-25T06:30:00Z');
const F = 'f-1';
const OWNER = 'u-owner';
const AREA = 'u-area';

const OUTLETS = [
  { id: 'b-and', name: 'Andheri', currency: 'INR', tz: 'Asia/Kolkata' },
  { id: 'b-dxb', name: 'Dubai', currency: 'AED', tz: 'Asia/Dubai' },
  {
    id: 'b-wh',
    name: 'DC',
    currency: 'INR',
    tz: 'Asia/Kolkata',
    kind: 'warehouse',
  },
  { id: 'b-unc', name: 'Uncovered', currency: 'INR', tz: 'Asia/Kolkata' },
];

type Raw = { text: string; values: unknown[] };

function sqlOf(args: unknown[]): Raw {
  const [first, ...rest] = args;
  if (first && typeof (first as any).sql === 'string') {
    return { text: (first as any).sql, values: (first as any).values };
  }
  return { text: (first as string[]).join('?'), values: rest };
}

function makeService(
  opts: {
    raw?: (q: Raw) => unknown[];
    areaOutlets?: string[];
  } = {},
) {
  const calls: Raw[] = [];
  const members = [
    { id: 'fu-1', userId: OWNER, role: 'franchise_owner', status: 'active' },
    { id: 'fu-2', userId: AREA, role: 'area_manager', status: 'active' },
  ];
  const businesses = OUTLETS.map((o) => ({
    id: o.id,
    name: o.name,
    slug: o.id,
    status: 'active',
    businessKind: o.kind ?? 'store',
    currency: o.currency,
    timezone: o.tz,
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: new Date('2026-01-01T00:00:00Z'),
  }));
  const prisma: any = {
    franchise: { findUnique: jest.fn(async () => ({ status: 'active' })) },
    franchiseUser: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          members.find((m) => m.userId === where.userId) ?? null,
      ),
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
    $queryRaw: jest.fn(async (...args: unknown[]) => {
      const q = sqlOf(args);
      calls.push(q);
      return opts.raw ? opts.raw(q) : [];
    }),
  };
  return { service: new HqReportingService(prisma), prisma, calls };
}

/** Every value bound into a statement, flattened (arrays spread). */
const bound = (calls: Raw[]) =>
  calls.flatMap((c) => c.values.flatMap((v) => (Array.isArray(v) ? v : [v])));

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
  (rollupPlan as jest.Mock).mockReset();
  (rollupPlan as jest.Mock).mockResolvedValue({ rolled: [], live: [] });
  (rolledSalesByDay as jest.Mock).mockReset();
});

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: any) => e.getResponse?.() ?? e,
  );

describe('RX-37 hq/stock', () => {
  const stockRaw = (q: Raw) => {
    if (q.text.includes('FROM catalogs WHERE franchise_id')) return [];
    if (q.text.includes('CROSS JOIN LATERAL')) {
      return [
        { sku: 'KUR-L', name: 'Kurta L' },
        { sku: 'KUR-M', name: 'Kurta M' },
        { sku: 'KUR-S', name: 'Kurta S' },
      ];
    }
    if (q.text.includes('FULL JOIN transit')) {
      return [
        // Andheri: 7 on hand, 3 on the way in.
        {
          business_id: 'b-and',
          key: 'KUR-M',
          variant_id: null,
          base_unit: 'pc',
          on_hand: '7.000',
          value: '3000.00',
          in_transit: '3.000',
          in_transit_value: '1200.00',
        },
        {
          business_id: 'b-wh',
          key: 'KUR-M',
          variant_id: null,
          base_unit: 'pc',
          on_hand: '14.000',
          value: '5600.00',
          in_transit: '0',
          in_transit_value: '0',
        },
        {
          business_id: 'b-dxb',
          key: 'KUR-M',
          variant_id: null,
          base_unit: 'pc',
          on_hand: '2.000',
          value: '80.00',
          in_transit: '0',
          in_transit_value: '0',
        },
        // Same SKU on another unit at one outlet: no cross-outlet quantity.
        {
          business_id: 'b-and',
          key: 'KUR-L',
          variant_id: null,
          base_unit: 'pc',
          on_hand: '1.000',
          value: '350.00',
          in_transit: '0',
          in_transit_value: '0',
        },
        {
          business_id: 'b-wh',
          key: 'KUR-L',
          variant_id: null,
          base_unit: 'g',
          on_hand: '-2.000',
          value: '0.00',
          in_transit: '0',
          in_transit_value: '0',
        },
      ];
    }
    if (q.text.includes('COUNT(*)::int AS items')) {
      return [
        {
          business_id: 'b-and',
          items: 2,
          value: '3350.00',
          in_transit_value: '1200.00',
        },
        {
          business_id: 'b-wh',
          items: 2,
          value: '5600.00',
          in_transit_value: '0',
        },
        {
          business_id: 'b-dxb',
          items: 1,
          value: '80.00',
          in_transit_value: '0',
        },
      ];
    }
    return [];
  };

  it('by SKU: cells per outlet, per-currency totals, never INR + AED; the uncovered outlet is named, never read', async () => {
    const { service, calls } = makeService({ raw: stockRaw });
    const s = await service.stock(F, OWNER, { by: 'sku', limit: 2 }, NOW);

    expect(s.outlets.map((o) => [o.businessId, o.kind])).toEqual([
      ['b-and', 'store'],
      ['b-dxb', 'store'],
      ['b-wh', 'warehouse'],
    ]);
    expect(s.notCovered).toEqual([{ businessId: 'b-unc', name: 'Uncovered' }]);
    expect(bound(calls)).not.toContain('b-unc');

    expect(s.rows.map((r) => r.key)).toEqual(['KUR-L', 'KUR-M']);
    expect(s.nextCursor).toBe('KUR-M');
    const m = s.rows[1];
    expect([m.baseUnit, m.onHand, m.inTransit]).toEqual([
      'pc',
      '23.000',
      '3.000',
    ]);
    expect(m.totals).toEqual([
      { currency: 'AED', value: '80.00', inTransitValue: '0.00' },
      { currency: 'INR', value: '8600.00', inTransitValue: '1200.00' },
    ]);
    expect(m.cells.find((c) => c.businessId === 'b-and')).toEqual({
      businessId: 'b-and',
      onHand: '7.000',
      inTransit: '3.000',
      value: '3000.00',
      inTransitValue: '1200.00',
    });
    const l = s.rows[0];
    expect([l.baseUnit, l.onHand, l.inTransit]).toEqual([null, null, null]);

    expect(s.outletTotals).toEqual([
      {
        businessId: 'b-and',
        currency: 'INR',
        items: 2,
        value: '3350.00',
        inTransitValue: '1200.00',
      },
      {
        businessId: 'b-dxb',
        currency: 'AED',
        items: 1,
        value: '80.00',
        inTransitValue: '0.00',
      },
      {
        businessId: 'b-wh',
        currency: 'INR',
        items: 2,
        value: '5600.00',
        inTransitValue: '0.00',
      },
    ]);
    expect(s.byCurrency).toEqual([
      { currency: 'AED', value: '80.00', inTransitValue: '0.00' },
      { currency: 'INR', value: '8950.00', inTransitValue: '1200.00' },
    ]);
  });

  it('values stock at the outlet formula and counts only open transfers dispatched after the join', async () => {
    const { service, calls } = makeService({ raw: stockRaw });
    await service.stock(F, OWNER, { by: 'sku' }, NOW);
    const cells = calls.find((c) => c.text.includes('FULL JOIN transit'));
    expect(cells.text).toContain(
      'round(greatest(i.stock_base, 0) * i.avg_cost_base, 2)',
    );
    expect(cells.text).toContain('t.dispatched_at >= s.joined_at');
    expect(cells.values).toEqual(
      expect.arrayContaining(['in_transit', 'partially_received']),
    );
    expect(cells.text).toContain('i.is_active');
  });

  it('later pages skip the whole-outlet totals', async () => {
    const { service, calls } = makeService({ raw: stockRaw });
    const s = await service.stock(F, OWNER, { by: 'sku', after: 'KUR-A' }, NOW);
    expect(s.outletTotals).toBeNull();
    expect(s.byCurrency).toBeNull();
    expect(calls.some((c) => c.text.includes('AS items'))).toBe(false);
    expect(bound(calls)).toContain('KUR-A');
  });

  it('an area manager reads only its outlets; an id outside the scope reads nothing', async () => {
    const { service, calls } = makeService({
      raw: stockRaw,
      areaOutlets: ['b-and'],
    });
    const s = await service.stock(F, AREA, { by: 'sku' }, NOW);
    expect(s.outlets.map((o) => o.businessId)).toEqual(['b-and']);
    const ids = bound(calls).filter(
      (v) => typeof v === 'string' && v.startsWith('b-'),
    );
    expect(new Set(ids)).toEqual(new Set(['b-and']));

    calls.length = 0;
    const none = await service.stock(
      F,
      AREA,
      { by: 'sku', businessId: 'b-wh' },
      NOW,
    );
    expect(none.outlets).toEqual([]);
    expect(none.rows).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('a non-member is refused before any stock is read', async () => {
    const { service, calls } = makeService({ raw: stockRaw });
    expect(
      await refusal(service.stock(F, 'u-stranger', {}, NOW)),
    ).toMatchObject({ code: 'FRANCHISE_ACCESS_DENIED' });
    expect(calls).toEqual([]);
  });

  it('by style with no brand catalog says so and reads no stock', async () => {
    const { service, calls } = makeService({ raw: stockRaw });
    const s = await service.stock(F, OWNER, { by: 'style' }, NOW);
    expect(s.brandCatalog).toBe(false);
    expect(s.rows).toEqual([]);
    expect(calls.map((c) => c.text)).toEqual([
      expect.stringContaining('FROM catalogs WHERE franchise_id'),
    ]);
  });

  it('by style: variant rows add up to the style cell; variants listed in catalog order', async () => {
    const { service } = makeService({
      raw: (q) => {
        if (q.text.includes('FROM catalogs WHERE franchise_id')) {
          return [{ id: 'cat-brand' }];
        }
        if (q.text.includes('FROM catalog_items ci')) {
          return [
            {
              id: 'm-kurta',
              name: 'Linen kurta',
              sku: null,
              style_code: 'LK-01',
              axes: [{ key: 'size', label: 'Size' }],
              variants: [
                { id: 'v-m', sku: 'KUR-M', values: { size: 'M' } },
                { id: 'v-l', sku: 'KUR-L', values: { size: 'L' } },
              ],
            },
          ];
        }
        if (q.text.includes('cand AS (')) {
          return [
            {
              business_id: 'b-and',
              key: 'm-kurta',
              variant_id: 'v-m',
              base_unit: 'pc',
              on_hand: '7',
              value: '3000',
              in_transit: '0',
              in_transit_value: '0',
            },
            {
              business_id: 'b-and',
              key: 'm-kurta',
              variant_id: 'v-l',
              base_unit: 'pc',
              on_hand: '2',
              value: '700',
              in_transit: '1',
              in_transit_value: '350',
            },
          ];
        }
        return [];
      },
    });
    const s = await service.stock(
      F,
      OWNER,
      { by: 'style', variants: true },
      NOW,
    );
    expect(s.brandCatalog).toBe(true);
    const [row] = s.rows;
    expect([row.key, row.styleCode, row.onHand, row.inTransit]).toEqual([
      'm-kurta',
      'LK-01',
      '9.000',
      '1.000',
    ]);
    expect(row.cells).toEqual([
      {
        businessId: 'b-and',
        onHand: '9.000',
        inTransit: '1.000',
        value: '3700.00',
        inTransitValue: '350.00',
      },
    ]);
    expect(
      row.variants.map((v) => [
        v.variantId,
        v.label,
        v.sku,
        v.cells[0]?.onHand,
      ]),
    ).toEqual([
      ['v-m', 'M', 'KUR-M', '7.000'],
      ['v-l', 'L', 'KUR-L', '2.000'],
    ]);
  });
});

describe('RX-37 hq/trend', () => {
  it('per currency, each outlet on its own days, buckets added up', async () => {
    const day = (date: string, net: number, bills = 1) => ({
      date,
      netSales: net,
      grossSales: net,
      refunds: 0,
      bills,
    });
    (rolledSalesByDay as jest.Mock).mockImplementation(async (_p, rq) =>
      rq.businessId === 'b-dxb'
        ? [day('2026-10-20', 10.1), day('2026-10-21', 20.2)]
        : rq.businessId === 'b-and'
          ? [day('2026-10-20', 100.105), day('2026-10-21', 0, 0)]
          : [day('2026-10-21', 0.005)],
    );
    const { service } = makeService();
    const t = await service.trend(
      F,
      OWNER,
      { from: '2026-10-20', to: '2026-10-21' },
      NOW,
    );
    expect(t.grain).toBe('day');
    expect(t.notCovered).toEqual([{ businessId: 'b-unc', name: 'Uncovered' }]);
    expect(
      t.currencies.map((c) => [
        c.currency,
        c.outlets,
        c.buckets.map((b) => [b.from, b.netSales, b.bills]),
      ]),
    ).toEqual([
      [
        'AED',
        1,
        [
          ['2026-10-20', 10.1, 1],
          ['2026-10-21', 20.2, 1],
        ],
      ],
      [
        'INR',
        2,
        [
          ['2026-10-20', 100.11, 1],
          ['2026-10-21', 0.01, 1],
        ],
      ],
    ]);
    // The uncovered outlet's days are never read.
    const read = (rolledSalesByDay as jest.Mock).mock.calls.map(
      (c) => c[1].businessId,
    );
    expect(read.sort()).toEqual(['b-and', 'b-dxb', 'b-wh']);
  });

  it('week grain: seven-day runs from `from`', async () => {
    (rolledSalesByDay as jest.Mock).mockImplementation(async (_p, rq) =>
      rq.businessId === 'b-and'
        ? [
            {
              date: '2026-10-01',
              netSales: 1,
              grossSales: 1,
              refunds: 0,
              bills: 1,
            },
            {
              date: '2026-10-07',
              netSales: 2,
              grossSales: 2,
              refunds: 0,
              bills: 1,
            },
            {
              date: '2026-10-08',
              netSales: 4,
              grossSales: 4,
              refunds: 0,
              bills: 1,
            },
          ]
        : [],
    );
    const { service } = makeService();
    const t = await service.trend(
      F,
      OWNER,
      {
        from: '2026-10-01',
        to: '2026-10-10',
        grain: 'week',
        businessId: 'b-and',
      },
      NOW,
    );
    expect(t.currencies).toHaveLength(1);
    expect(
      t.currencies[0].buckets.map((b) => [b.from, b.to, b.netSales]),
    ).toEqual([
      ['2026-10-01', '2026-10-07', 3],
      ['2026-10-08', '2026-10-10', 4],
    ]);
  });
});

describe('RX-37 hq/top-items', () => {
  it('ranks per currency in one statement over reportable outlets only', async () => {
    const { service, calls } = makeService({
      raw: () => [
        {
          currency: 'AED',
          key: 'm-1',
          menu_item_id: 'm-1',
          name: 'Kurta',
          sku: null,
          quantity: '2',
          value: '50.005',
          outlets: 1,
          total_quantity: '2',
          total_value: '50.005',
          n: 1,
        },
        {
          currency: 'INR',
          key: 'm-1',
          menu_item_id: 'm-1',
          name: 'Kurta',
          sku: null,
          quantity: '9',
          value: '13491',
          outlets: 2,
          total_quantity: '10',
          total_value: '13990',
          n: 2,
        },
      ],
    });
    (rollupPlan as jest.Mock).mockResolvedValue({
      rolled: ['2026-10-20'],
      live: [],
    });
    const t = await service.topItems(F, OWNER, { period: 'week' }, NOW);
    expect(t.level).toBe('style');
    expect(
      t.currencies.map((c) => [
        c.currency,
        c.items[0].value,
        c.totalValue,
        c.count,
      ]),
    ).toEqual([
      ['AED', 50.01, 50.01, 1],
      ['INR', 13491, 13990, 2],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain('sales_daily_items');
    expect(bound(calls)).not.toContain('b-unc');
  });

  it('a style by variant reads invoice lines live, ≤ 92 days', async () => {
    const { service, calls } = makeService({
      raw: () => [
        {
          currency: 'INR',
          key: 'v-m',
          menu_item_id: 'm-1',
          name: 'M',
          sku: 'KUR-M',
          quantity: '3',
          value: '4497',
          outlets: 1,
          total_quantity: '4',
          total_value: '5996',
          n: 2,
        },
      ],
    });
    const t = await service.topItems(
      F,
      OWNER,
      { from: '2026-10-01', to: '2026-10-20', style: 'm-1' },
      NOW,
    );
    expect(t.level).toBe('variant');
    expect(t.currencies[0].items[0]).toMatchObject({
      key: 'v-m',
      name: 'M',
      sku: 'KUR-M',
      quantity: 3,
    });
    expect(calls[0].text).toContain("li->>'variantId'");
    expect(calls[0].text).not.toContain('sales_daily_items');

    expect(
      await refusal(
        service.topItems(
          F,
          OWNER,
          { from: '2026-01-01', to: '2026-06-30', style: 'm-1' },
          NOW,
        ),
      ),
    ).toMatchObject({ code: 'HQ_RANGE_TOO_LONG', details: { maxDays: 92 } });
  });
});

describe('currencyTotals', () => {
  it('adds outlet totals per currency only', () => {
    expect(
      currencyTotals([
        {
          businessId: 'a',
          currency: 'INR',
          items: 1,
          value: '0.10',
          inTransitValue: '0.20',
        },
        {
          businessId: 'b',
          currency: 'INR',
          items: 1,
          value: '0.20',
          inTransitValue: '0.10',
        },
        {
          businessId: 'c',
          currency: 'AED',
          items: 1,
          value: '5.00',
          inTransitValue: '0.00',
        },
      ]),
    ).toEqual([
      { currency: 'AED', value: '5.00', inTransitValue: '0.00' },
      { currency: 'INR', value: '0.30', inTransitValue: '0.30' },
    ]);
  });
});

describe('RX-22 hq/offers', () => {
  const offerRows = (q: Raw) =>
    q.text.includes('WITH inv AS')
      ? [
          {
            rid: 'b-and',
            currency: 'INR',
            pid: 'p-b1g1',
            name: 'B1G1',
            bills: 3,
            units: '6',
            discount: '1797.00',
            sales: '1797.00',
          },
          {
            rid: 'b-wh',
            currency: 'INR',
            pid: 'p-b1g1',
            name: 'B1G1',
            bills: 1,
            units: '2',
            discount: '599.00',
            sales: '599.00',
          },
          {
            rid: 'b-and',
            currency: 'INR',
            pid: 'p-own',
            name: 'Own 10%',
            bills: 1,
            units: '1',
            discount: '100.00',
            sales: '900.00',
          },
          {
            rid: 'b-dxb',
            currency: 'AED',
            pid: 'p-b1g1',
            name: 'B1G1',
            bills: 1,
            units: '2',
            discount: '50.00',
            sales: '50.00',
          },
        ]
      : [];

  it('per currency, per scheme, split per outlet; brand schemes marked; the uncovered outlet never read', async () => {
    const { service, prisma, calls } = makeService({ raw: offerRows });
    prisma.promotion = {
      findMany: jest.fn(async ({ where }: any) =>
        where.franchiseId === F ? [{ id: 'p-b1g1' }] : [],
      ),
    };
    const out = await service.offers(F, OWNER, { period: 'week' }, NOW);
    expect(out.money).toBe(true);
    expect(out.notCovered).toEqual([
      { businessId: 'b-unc', name: 'Uncovered' },
    ]);
    expect(bound(calls)).not.toContain('b-unc');
    // Each outlet is read in its own currency.
    const offer = calls.find((c) => c.text.includes('WITH inv AS'));
    expect(offer.values).toEqual(
      expect.arrayContaining(['b-and', 'INR', 'b-dxb', 'AED']),
    );
    expect(out.currencies.map((c) => [c.currency, c.discount])).toEqual([
      ['AED', 50],
      ['INR', 2496],
    ]);
    const inr = out.currencies[1];
    expect(
      inr.rows.map((r) => [
        r.promotionId,
        r.scope,
        r.bills,
        r.units,
        r.discount,
        r.sales,
      ]),
    ).toEqual([
      ['p-b1g1', 'brand', 4, 8, 2396, 2396],
      ['p-own', 'outlet', 1, 1, 100, 900],
    ]);
    expect(inr.rows[0].outlets.map((o) => [o.name, o.discount])).toEqual([
      ['Andheri', 1797],
      ['DC', 599],
    ]);
  });

  it('an area manager reads only its outlets', async () => {
    const { service, prisma, calls } = makeService({
      raw: offerRows,
      areaOutlets: ['b-and'],
    });
    prisma.promotion = { findMany: jest.fn(async () => []) };
    await service.offers(F, AREA, {}, NOW);
    const offer = calls.find((c) => c.text.includes('WITH inv AS'));
    expect(offer.values).toContain('b-and');
    expect(bound(calls)).not.toContain('b-dxb');
    expect(bound(calls)).not.toContain('b-wh');
  });

  it('a non-member is refused before anything is read', async () => {
    const { service, calls } = makeService({ raw: offerRows });
    const e = await refusal(service.offers(F, 'u-stranger', {}, NOW));
    expect(e.code).toBe('FRANCHISE_ACCESS_DENIED');
    expect(calls).toEqual([]);
  });
});

describe('rowDisplayUnit (CQ-25: the stock matrix shows a display unit)', () => {
  it('the outlets’ one display unit when the base unit agrees', () => {
    expect(
      rowDisplayUnit('g', [{ display_unit: 'kg' }, { display_unit: 'kg' }]),
    ).toBe('kg');
  });
  it('a transit-only cell (no stock item) does not decide it', () => {
    expect(
      rowDisplayUnit('g', [{ display_unit: 'kg' }, { display_unit: null }]),
    ).toBe('kg');
  });
  it('null when outlets differ, or base units differ (shown in base units)', () => {
    expect(
      rowDisplayUnit('g', [{ display_unit: 'kg' }, { display_unit: 'g' }]),
    ).toBeNull();
    expect(rowDisplayUnit(null, [{ display_unit: 'kg' }])).toBeNull();
    expect(rowDisplayUnit('pc', [])).toBeNull();
  });
});
