import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { joinStockFacts, resolveAnalyticsRange } from 'src/lib/reporting';
import {
  RETAIL_REPORT_ROLES,
  RetailReportsService,
} from './retail-reports.service';

/**
 * RX-46 retail reports over a hand-built outlet (figures checked by hand
 * in the comments):
 *
 *  - Shirt (style s1, category Shirts): S = stock item i1 (on hand 4, WAC
 *    100, value 400; in the period received 2, sold 8, cost of sales 800),
 *    M = i2 (on hand 6, WAC 100, value 600; received 10, sold 4, cost 400).
 *  - Hangers i3: raw supply, not linked to a style (on hand 100 at 0.50).
 *  - Jeans 32 = i4: on hand −1 (valued at 0).
 *  - Sales: Shirt S 8 pcs ₹1,600 net, Shirt M 4 pcs ₹800, and a USD line.
 *
 * Every statement is checked for the business id (tenant scope), and STAFF
 * are refused before any statement runs.
 */
const BIZ = 'biz-1';
const NOW = new Date('2026-10-27T06:00:00Z'); // 11:30 in Kolkata
const TZ = 'Asia/Kolkata';

const item = (over: Record<string, unknown>) => ({
  sku: 'X',
  name: 'X',
  category: 'Retail',
  base_unit: 'pc',
  is_active: true,
  stock_base: '0',
  avg_cost_base: '0',
  value: '0',
  ...over,
});

const ITEMS = [
  item({
    id: 'i1',
    sku: 'MOXF01-S',
    name: 'Oxford Shirt · S',
    stock_base: '4',
    avg_cost_base: '100',
    value: '400.00',
  }),
  item({
    id: 'i2',
    sku: 'MOXF01-M',
    name: 'Oxford Shirt · M',
    stock_base: '6',
    avg_cost_base: '100',
    value: '600.00',
  }),
  item({
    id: 'i3',
    sku: 'HANGER',
    name: 'Hangers',
    category: 'Supplies',
    stock_base: '100',
    avg_cost_base: '0.5',
    value: '50.00',
  }),
  item({
    id: 'i4',
    sku: 'JNS-32',
    name: 'Jeans · 32',
    stock_base: '-1',
    avg_cost_base: '500',
    value: '0.00',
  }),
];
const LINKS = [
  { recipe_id: 'r1', item_id: 's1', variant_id: 'v1', inventory_item_id: 'i1' },
  { recipe_id: 'r2', item_id: 's1', variant_id: 'v2', inventory_item_id: 'i2' },
  { recipe_id: 'r4', item_id: 's2', variant_id: 'v3', inventory_item_id: 'i4' },
];
const STYLES = [
  {
    catalog_id: 'cat',
    id: 's1',
    name: 'Oxford Shirt',
    style_code: 'MOXF01',
    category_id: 'c1',
    category_name: 'Shirts',
  },
  {
    catalog_id: 'cat',
    id: 's2',
    name: 'Jeans',
    style_code: null,
    category_id: 'c2',
    category_name: 'Jeans',
  },
];
const VARIANTS = [
  { catalog_id: 'cat', id: 'v1', item_id: 's1', sort_order: 0 },
  { catalog_id: 'cat', id: 'v2', item_id: 's1', sort_order: 1 },
  { catalog_id: 'cat', id: 'v9', item_id: 's1', sort_order: 2 },
  { catalog_id: 'cat', id: 'v3', item_id: 's2', sort_order: 0 },
];
const VALUES = [
  { catalog_id: 'cat', variant_id: 'v1', value: 'S' },
  { catalog_id: 'cat', variant_id: 'v2', value: 'M' },
  { catalog_id: 'cat', variant_id: 'v9', value: 'L' },
  { catalog_id: 'cat', variant_id: 'v3', value: '32' },
];
const MOVES = [
  // i1: received 2, sold 8 since the start: Σ qty = −6 → opening 10;
  // value moved 200 − 800 = −600 → opening value 1,000.
  {
    inventory_item_id: 'i1',
    q_start: '-6',
    q_end: null,
    v_start: '-600',
    v_end: null,
    received: '2',
    sold: '8',
    cogs: '800',
  },
  // i2: received 10, sold 4: Σ qty = 6 → opening 0; value 1,000 − 400 = 600.
  {
    inventory_item_id: 'i2',
    q_start: '6',
    q_end: null,
    v_start: '600',
    v_end: null,
    received: '10',
    sold: '4',
    cogs: '400',
  },
];

const LAYERS = [
  // i1: 4 on hand → 2 from 20 Oct (7 days), 2 from 1 Sep (56 days).
  {
    id: 'i1',
    layers: [
      ['2026-10-20', '2'],
      ['2026-09-01', '5'],
    ],
  },
  // i3: 100 from 1 Jan (299 days).
  { id: 'i3', layers: [['2026-01-01', '100']] },
];
const SALES = [
  {
    currency: 'INR',
    key: 's1',
    variant: 'v1',
    name: 'Oxford Shirt',
    category_id: 'c1',
    quantity: '8',
    net: '1600',
  },
  {
    currency: 'INR',
    key: 's1',
    variant: 'v2',
    name: 'Oxford Shirt',
    category_id: 'c1',
    quantity: '4',
    net: '800',
  },
  {
    currency: 'USD',
    key: 's1',
    variant: 'v1',
    name: 'Oxford Shirt',
    category_id: 'c1',
    quantity: '1',
    net: '30',
  },
  // A service line: no stock item of its own, so no cost on record.
  {
    currency: 'INR',
    key: 'svc',
    variant: '',
    name: 'Alteration',
    category_id: null,
    quantity: '1',
    net: '500',
  },
];
const BOOKS = [
  {
    ledger: '1050.01',
    books: '1000',
    has_books: true,
    pending: 2,
    off_items: 0,
    off_value: '0',
  },
];
const AXIS_VALUES = [
  { id: 'v1', item_id: 's1', category_id: 'c1', value: 'S', sort_order: 0 },
  { id: 'v2', item_id: 's1', category_id: 'c1', value: 'M', sort_order: 1 },
  { id: 'v9', item_id: 's1', category_id: 'c1', value: 'L', sort_order: 2 },
];
const OPTIONS = [
  {
    kind: 'category',
    id: 'c1',
    name: 'Shirts',
    style_code: null,
    category_id: null,
  },
  {
    kind: 'collection',
    id: 'g1',
    name: 'Diwali 2026',
    style_code: null,
    category_id: null,
  },
  {
    kind: 'style',
    id: 's1',
    name: 'Oxford Shirt',
    style_code: 'MOXF01',
    category_id: 'c1',
  },
];

/**
 * Rows per statement, by a fragment of its SQL (first match wins; the books
 * figures go first because they also value stock items).
 */
const FIXTURES: ReadonlyArray<[string, unknown[]]> = [
  ['accounting_outbox', BOOKS],
  ['round(greatest(i.stock_base, 0)', ITEMS],
  ['FROM recipes r', LINKS],
  ['FROM catalog_items ci', STYLES],
  ['SELECT v.catalog_id, v.id, v.item_id, v.sort_order', VARIANTS],
  ['FROM catalog_variant_values vv', VALUES],
  ['AS q_start', MOVES],
  ['FROM catalog_group_items g', [{ catalog_id: 'cat', item_id: 's2' }]],
  ['json_build_array(day::text', LAYERS],
  ['WITH lines AS', SALES],
  ['FROM catalog_variants v', AXIS_VALUES],
  ['catalog_item_axes', OPTIONS],
];

function makeService() {
  const statements: Prisma.Sql[] = [];
  const $queryRaw = jest.fn((sql: Prisma.Sql) => {
    statements.push(sql);
    const hit = FIXTURES.find(([fragment]) => sql.sql.includes(fragment));
    return Promise.resolve(hit ? hit[1] : []);
  });
  const prisma = { $queryRaw } as never;
  const analytics = {
    range: jest.fn((_b: string, q: { from?: string; to?: string }, now: Date) =>
      Promise.resolve({
        ctx: { currency: 'INR', timeZone: TZ },
        range: resolveAnalyticsRange(q, TZ, now),
      }),
    ),
  } as never;
  return {
    svc: new RetailReportsService(prisma, analytics),
    statements,
    $queryRaw,
  };
}

const MANAGER = USER_ROLES.MANAGER;
const PERIOD = { from: '2026-10-01', to: '2026-10-30' };

describe('RetailReportsService', () => {
  it('scopes every statement to the business', async () => {
    const { svc, statements } = makeService();
    await svc.valuation(BIZ, {}, MANAGER, NOW);
    await svc.ageing(BIZ, {}, MANAGER, NOW);
    await svc.sellThrough(BIZ, PERIOD, MANAGER, NOW);
    await svc.gmroi(BIZ, PERIOD, MANAGER, NOW);
    await svc.abc(BIZ, { ...PERIOD, measure: 'margin' }, MANAGER, NOW);
    await svc.sizeCurve(BIZ, { ...PERIOD, item: 's1' }, MANAGER, NOW);
    await svc.options(BIZ, MANAGER);
    expect(statements.length).toBeGreaterThan(10);
    for (const s of statements) expect(s.values).toContain(BIZ);
  });

  it('refuses STAFF before reading anything; accountants may read', async () => {
    const { svc, $queryRaw } = makeService();
    for (const call of [
      () => svc.valuation(BIZ, {}, USER_ROLES.STAFF, NOW),
      () => svc.ageing(BIZ, {}, USER_ROLES.STAFF, NOW),
      () => svc.sellThrough(BIZ, PERIOD, USER_ROLES.STAFF, NOW),
      () => svc.gmroi(BIZ, PERIOD, USER_ROLES.STAFF, NOW),
      () => svc.abc(BIZ, PERIOD, USER_ROLES.STAFF, NOW),
      () => svc.sizeCurve(BIZ, PERIOD, USER_ROLES.STAFF, NOW),
      () => svc.options(BIZ, USER_ROLES.STAFF),
      () => svc.csv('valuation', BIZ, {}, USER_ROLES.STAFF, NOW),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect($queryRaw).not.toHaveBeenCalled();
    expect(RETAIL_REPORT_ROLES).toContain(USER_ROLES.ACCOUNTANT);
    expect(RETAIL_REPORT_ROLES).not.toContain(USER_ROLES.STAFF);
    await expect(
      svc.valuation(BIZ, {}, USER_ROLES.ACCOUNTANT, NOW),
    ).resolves.toBeTruthy();
  });

  it('values stock at WAC by category and checks parity with the ledger and books', async () => {
    const { svc } = makeService();
    const v = await svc.valuation(BIZ, {}, MANAGER, NOW);
    // Shirts 400 + 600 = 1,000; Supplies (unlinked) 50; Jeans −1 pc = 0.
    expect(
      v.rows.map((r) => [r.key, r.value, r.items, r.negativeItems]),
    ).toEqual([
      ['c1', 1000, 2, 0],
      ['stock:Supplies', 50, 1, 0],
      ['c2', 0, 1, 1],
    ]);
    expect(v.rows[1].linked).toBe(false);
    expect(v.totalValue).toBe(1050);
    expect(v.totalOnHand).toBe(109); // 4 + 6 + 100 − 1
    // valuation − ledger = 1,050 − 1,050.01; ledger − books = 50.01 (2 pending).
    expect(v.parity).toEqual({
      valuation: 1050,
      stockLedger: 1050.01,
      books: 1000,
      ledgerDifference: -0.01,
      offLedgerItems: 0,
      offLedgerDifference: 0,
      roundingDifference: -0.01,
      booksDifference: 50.01,
      pendingDocuments: 2,
      complete: true,
    });
    const filtered = await svc.valuation(BIZ, { category: 'c1' }, MANAGER, NOW);
    expect(filtered.parity.complete).toBe(false);
  });

  it('ages on-hand by FIFO receipt layers, valued at WAC', async () => {
    const { svc } = makeService();
    const a = await svc.ageing(BIZ, { by: 'style' }, MANAGER, NOW);
    expect(a.buckets).toEqual([
      '0-30',
      '31-60',
      '61-90',
      '91-180',
      '181-365',
      '366+',
    ]);
    const s = a.rows.find((r) => r.key === 's1');
    // i1: 2 at 7 days, 2 at 56 days; i2 (no receipts): 6 unknown.
    expect(s.bucketQty).toEqual([2, 2, 0, 0, 0, 0]);
    expect(s.bucketValue).toEqual([200, 200, 0, 0, 0, 0]);
    expect([s.unknownQty, s.unknownValue]).toEqual([6, 600]);
    expect(s.value).toBe(1000);
    const h = a.rows.find((r) => r.key === 'sku:HANGER');
    expect(h.bucketQty[4]).toBe(100); // 299 days
    expect(h.bucketValue[4]).toBe(50);
    // Total adds up to the valuation (Jeans −1 is skipped: nothing on hand).
    const t = a.total;
    const sum = t.bucketValue.reduce((x, y) => x + y, 0) + t.unknownValue;
    expect(sum).toBe(1050);
    expect(t.oldestDays).toBe(299);
  });

  it('computes sell-through per style and per variant', async () => {
    const { svc } = makeService();
    const st = await svc.sellThrough(BIZ, PERIOD, MANAGER, NOW);
    // Shirt: opening 10 + 0, received 12, sold 12 → 12 / 22 = 0.5455.
    expect(st.rows).toHaveLength(1);
    expect(st.rows[0]).toMatchObject({
      key: 's1',
      opening: 10,
      received: 12,
      sold: 12,
      closing: 10,
      sellThrough: 0.5455,
    });
    const v = await svc.sellThrough(
      BIZ,
      { ...PERIOD, by: 'variant' },
      MANAGER,
      NOW,
    );
    // S: 8 / (10 + 2) = 0.6667; M: 4 / (0 + 10) = 0.4.
    expect(v.rows.map((r) => [r.key, r.sellThrough])).toEqual([
      ['v1', 0.6667],
      ['v2', 0.4],
    ]);
  });

  it('computes GMROI from net sales, cost of sales and average stock at cost', async () => {
    const { svc, statements } = makeService();
    const g = await svc.gmroi(BIZ, { ...PERIOD, by: 'style' }, MANAGER, NOW);
    const s = g.rows.find((r) => r.key === 's1');
    // Revenue 1,600 + 800 = 2,400 (the USD line is left out); cost 1,200;
    // margin 1,200 (50 %); opening value 400 + 600 + 0 + 0 = 1,000, closing
    // 1,000 → average 1,000; GMROI 1.2; 1–30 Oct seen on the 27th is 27 days → × 365/27 = 16.2222.
    expect(s).toMatchObject({
      revenue: 2400,
      cogs: 1200,
      margin: 1200,
      marginPct: 0.5,
      openingValue: 1000,
      closingValue: 1000,
      averageInventory: 1000,
      gmroi: 1.2,
      gmroiAnnualised: 16.2222,
    });
    expect(g.days).toBe(27);
    // The ₹500 service line has no cost on record: left out, reported.
    expect(g.unmatchedRevenue).toBe(500);
    expect(g.total.revenue).toBe(2400);
    // Cost of sales counts only orders in the business currency (the USD
    // sale is out of revenue, so its cost is out too).
    const moves = statements.find((x) => x.sql.includes('AS q_start'));
    expect(moves?.sql).toContain('o.currency');
    expect(moves?.values).toContain('INR');
    expect(g.otherCurrencies).toEqual(['USD']);
  });

  it('classes ABC by revenue per currency and by margin in the business currency', async () => {
    const { svc } = makeService();
    const rev = await svc.abc(BIZ, { ...PERIOD, by: 'variant' }, MANAGER, NOW);
    expect(rev.currencies.map((c) => c.currency)).toEqual(['INR', 'USD']);
    // INR: S 1,600, M 800 and the ₹500 service (revenue ABC keeps it):
    // total 2,900; before-shares 0, .5517, .8276 → A, A, B.
    expect(rev.currencies[0].rows.map((r) => [r.key, r.abc, r.share])).toEqual([
      ['v1', 'A', 0.5517],
      ['v2', 'A', 0.2759],
      ['svc', 'B', 0.1724],
    ]);
    expect(rev.thresholds).toEqual({ a: 80, b: 15, c: 5 });
    const mar = await svc.abc(
      BIZ,
      { ...PERIOD, by: 'variant', measure: 'margin', a: '50', b: '30' },
      MANAGER,
      NOW,
    );
    // Margin: S 1,600 − 800 = 800, M 800 − 400 = 400; INR only.
    expect(mar.currencies.map((c) => c.currency)).toEqual(['INR']);
    expect(mar.currencies[0].rows.map((r) => [r.key, r.value, r.abc])).toEqual([
      ['v1', 800, 'A'],
      ['v2', 400, 'B'], // before-share .6667 ≥ .50, < .80
    ]);
    expect(mar.currencies[0].classes).toEqual([
      { abc: 'A', count: 1, value: 800, share: 0.6667 },
      { abc: 'B', count: 1, value: 400, share: 0.3333 },
      { abc: 'C', count: 0, value: 0, share: 0 },
    ]);
  });

  it('draws the size curve: units sold vs on hand per size', async () => {
    const { svc } = makeService();
    const c = await svc.sizeCurve(BIZ, { ...PERIOD, item: 's1' }, MANAGER, NOW);
    // Sold (all currencies, units): S 8 + 1 = 9, M 4 → 13; on hand S 4, M 6.
    expect(c.rows.map((r) => [r.size, r.sold, r.onHand])).toEqual([
      ['S', 9, 4],
      ['M', 4, 6],
    ]);
    // S: sold 9/13 = .6923, stock 4/10 = .4 → gap −29.23 pts.
    expect(c.rows[0].soldShare).toBe(0.6923);
    expect(c.rows[0].stockShare).toBe(0.4);
    expect(c.rows[0].gapPts).toBe(-29.23);
    expect(c.item).toEqual({ id: 's1', name: 'Oxford Shirt' });
  });

  it('exports every row as CSV with a preamble naming the report', async () => {
    const { svc } = makeService();
    const csv = await svc.csv('sell-through', BIZ, PERIOD, MANAGER, NOW);
    expect(csv.preamble).toContain('2026-10-01 to 2026-10-30');
    expect(csv.headers).toContain('Sell-through %');
    expect(csv.rows[0]).toEqual([
      'Oxford Shirt',
      'MOXF01',
      10,
      12,
      12,
      10,
      '54.55',
    ]);
    expect(csv.rows[csv.rows.length - 1][0]).toBe('Total');
    const val = await svc.csv('valuation', BIZ, {}, MANAGER, NOW);
    expect(val.rows[val.rows.length - 1]).toEqual([
      'Total',
      '',
      4,
      109,
      '1050.00',
      'INR',
    ]);
  });

  it('rejects malformed ageing edges and ABC thresholds', async () => {
    const { svc } = makeService();
    await expect(
      svc.ageing(BIZ, { edges: '60,30' }, MANAGER, NOW),
    ).rejects.toThrow();
    await expect(
      svc.abc(BIZ, { ...PERIOD, a: '90', b: '20' }, MANAGER, NOW),
    ).rejects.toThrow();
  });

  it('filters by collection (the season): only its styles', async () => {
    const { svc } = makeService();
    // The collection holds Jeans (s2) only.
    const v = await svc.valuation(
      BIZ,
      { collection: 'g1', by: 'style' },
      MANAGER,
      NOW,
    );
    expect(v.rows.map((r) => r.key)).toEqual(['s2']);
    expect(v.parity.complete).toBe(false);
    const st = await svc.sellThrough(
      BIZ,
      { ...PERIOD, collection: 'g1' },
      MANAGER,
      NOW,
    );
    expect(st.rows).toEqual([]);
  });
});

describe('joinStockFacts (CAT-9 link rule)', () => {
  const style = (id: string) => ({
    catalog_id: 'cat',
    id,
    name: id,
    style_code: null,
    category_id: 'c',
    category_name: 'C',
  });
  const item = (id: string) => ({
    id,
    sku: id,
    name: id,
    category: 'Retail',
    base_unit: 'pc',
    is_active: true,
    stock_base: '1',
    avg_cost_base: '1',
    value: '1.00',
  });
  const base = {
    items: ['a', 'b', 'c', 'd'].map(item),
    styles: [style('sv'), style('plain')],
    variants: [{ catalog_id: 'cat', id: 'v1', item_id: 'sv', sort_order: 0 }],
    values: [],
    moves: [],
  };

  it('links a variant recipe of the style and a base recipe of a style without variants', () => {
    const f = joinStockFacts({
      ...base,
      links: [
        {
          recipe_id: 'r1',
          item_id: 'sv',
          variant_id: 'v1',
          inventory_item_id: 'a',
        },
        {
          recipe_id: 'r2',
          item_id: 'plain',
          variant_id: null,
          inventory_item_id: 'b',
        },
        // A base recipe of a style that has variants is not a stock link.
        {
          recipe_id: 'r3',
          item_id: 'sv',
          variant_id: null,
          inventory_item_id: 'c',
        },
        // A variant that isn't the style's (a modifier option id) is not one.
        {
          recipe_id: 'r4',
          item_id: 'plain',
          variant_id: 'v1',
          inventory_item_id: 'd',
        },
      ],
    });
    expect(f.map((x) => [x.id, x.itemId, x.variantId])).toEqual([
      ['a', 'sv', 'v1'],
      ['b', 'plain', null],
      ['c', null, null],
      ['d', null, null],
    ]);
  });

  it('gives a stock item linked twice to its first owner only', () => {
    const f = joinStockFacts({
      ...base,
      links: [
        {
          recipe_id: 'r9',
          item_id: 'sv',
          variant_id: 'v1',
          inventory_item_id: 'a',
        },
        {
          recipe_id: 'r1',
          item_id: 'plain',
          variant_id: null,
          inventory_item_id: 'a',
        },
      ],
    });
    // 'plain' < 'sv': the first owner by (item, variant, recipe).
    expect(f.find((x) => x.id === 'a')?.itemId).toBe('plain');
    expect(f).toHaveLength(4);
  });

  it('applies the linked-only and style filters', () => {
    const links = [
      {
        recipe_id: 'r1',
        item_id: 'sv',
        variant_id: 'v1',
        inventory_item_id: 'a',
      },
      {
        recipe_id: 'r2',
        item_id: 'plain',
        variant_id: null,
        inventory_item_id: 'b',
      },
    ];
    expect(
      joinStockFacts({ ...base, links }, { linkedOnly: true }).map((x) => x.id),
    ).toEqual(['a', 'b']);
    expect(
      joinStockFacts({ ...base, links }, { itemId: 'sv' }).map((x) => x.id),
    ).toEqual(['a']);
  });

  // CS-1 characterization: the category and collection filters, and every
  // field of a linked, a base-linked and an unlinked fact.
  const twoLinks = [
    {
      recipe_id: 'r1',
      item_id: 'sv',
      variant_id: 'v1',
      inventory_item_id: 'a',
    },
    {
      recipe_id: 'r2',
      item_id: 'plain',
      variant_id: null,
      inventory_item_id: 'b',
    },
  ];

  it('applies the category filter and drops unlinked stock under it', () => {
    const styles = [style('sv'), { ...style('plain'), category_id: 'other' }];
    const ids = (f: { categoryId: string }) =>
      joinStockFacts({ ...base, styles, links: twoLinks }, f).map((x) => x.id);
    expect(ids({ categoryId: 'c' })).toEqual(['a']);
    expect(ids({ categoryId: 'other' })).toEqual(['b']);
  });

  it('keeps only styles in the collection; an empty collection keeps nothing', () => {
    const ids = (collection: Set<string> | null) =>
      joinStockFacts({ ...base, links: twoLinks, collection }).map((x) => x.id);
    expect(ids(new Set(['cat|plain']))).toEqual(['b']);
    expect(ids(new Set())).toEqual([]);
    expect(ids(null)).toEqual(['a', 'b', 'c', 'd']);
  });

  const moveOfA = {
    inventory_item_id: 'a',
    q_start: '-6',
    q_end: '1',
    v_start: '-600',
    v_end: '100',
    received: '2',
    sold: '8',
    cogs: '800',
  };
  /** Every field of the variant-linked fact `a` (decimals as strings). */
  const linkedA = {
    id: 'a',
    sku: 'a',
    name: 'a',
    stockCategory: 'Retail',
    baseUnit: 'pc',
    isActive: true,
    onHand: '1',
    avgCost: '1',
    value: '1',
    itemId: 'sv',
    variantId: 'v1',
    styleName: 'sv',
    styleCode: 'SV01',
    categoryId: 'c',
    categoryName: 'C',
    axisValue: 'M',
    variantOrder: 3,
    qtySinceStart: '-6',
    qtySinceEnd: '1',
    valueSinceStart: '-600',
    valueSinceEnd: '100',
    received: '2',
    sold: '8',
    cogs: '800',
  };
  const plain = (x: object) =>
    Object.fromEntries(
      Object.entries(x).map(([k, v]) => [
        k,
        v instanceof Prisma.Decimal ? v.toString() : v,
      ]),
    );

  it('maps dimensions, axis value and movements', () => {
    const f = joinStockFacts({
      ...base,
      styles: [{ ...style('sv'), style_code: 'SV01' }, style('plain')],
      variants: [{ catalog_id: 'cat', id: 'v1', item_id: 'sv', sort_order: 3 }],
      values: [{ catalog_id: 'cat', variant_id: 'v1', value: ' M ' }],
      moves: [moveOfA],
      links: twoLinks,
    });
    expect(f.map(plain)).toEqual([
      linkedA,
      expect.objectContaining({
        id: 'b',
        itemId: 'plain',
        variantId: null,
        axisValue: null,
        variantOrder: null,
        categoryId: 'c',
        received: '0',
      }),
      expect.objectContaining({
        id: 'c',
        itemId: null,
        variantId: null,
        styleName: null,
        styleCode: null,
        categoryId: null,
        categoryName: null,
        axisValue: null,
        variantOrder: null,
        cogs: '0',
      }),
      expect.objectContaining({ id: 'd', itemId: null }),
    ]);
    expect(Object.keys(f[2])).toHaveLength(24);
  });
});
