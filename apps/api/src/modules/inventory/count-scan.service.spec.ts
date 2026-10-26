// RX-12 scan stock audit (retail-erp-plan §6 lane S) on the in-memory stock
// ledger: a variant barcode resolves through its stock link; scans from
// several devices and zones add up on one line; a typed entry adds to them;
// a retried scan counts once; take-backs stay inside their zone; blind STAFF
// get no expected; and the post: variance valued at the average cost, a
// reason per out-of-band line, the owner-approval threshold on the gross
// value, one `stock_adjustment` accounting row in the same transaction.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/catalog', () => ({
  readByCode: jest.fn(),
  readPricingMenu: jest.fn(),
  withCatalogScope: jest.fn(),
}));
jest.mock('./variant-stock-link', () => ({
  ensureBrandVariantStock: jest.fn(),
  refsWithoutLink: jest.requireActual('./variant-stock-link').refsWithoutLink,
}));

import { USER_ROLES } from '@ocopus/domain';
import { readByCode, readPricingMenu } from 'src/modules/catalog';
import { ensureBrandVariantStock } from './variant-stock-link';
import { CountService } from './count.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

const STAFF = { userId: 'u-s', name: 'Sam', role: USER_ROLES.STAFF };
const STAFF_2 = { userId: 'u-s2', name: 'Rita', role: USER_ROLES.STAFF };
const MANAGER = { userId: 'u-m', name: 'Asha', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-o',
  name: 'Omar',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const ACCOUNTANT = { userId: 'u-a', name: 'Ali', role: USER_ROLES.ACCOUNTANT };

const NOW = new Date('2026-10-26T10:00:00Z');

/** A kurta style in M and L, each variant linked to its own stock item. */
const KURTA = {
  id: 'style-kurta',
  name: 'Kurta',
  variantAxes: [{ key: 'size', label: 'Size' }],
  variants: [
    {
      id: 'v-m',
      values: { size: 'M' },
      barcode: '2000000000015',
      sku: 'KUR-M',
    },
    {
      id: 'v-l',
      values: { size: 'L' },
      barcode: '2000000000022',
      sku: 'KUR-L',
    },
    {
      id: 'v-xl',
      values: { size: 'XL' },
      barcode: '2000000000039',
      sku: 'KUR-XL',
    },
  ],
};
const piece = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  businessId: 'r-1',
  name: id,
  category: 'retail',
  kind: 'retail',
  baseUnit: 'pc',
  displayUnit: 'piece',
  stockBase: '10',
  avgCostBase: '450',
  ...over,
});
const ITEMS = [
  piece('kurta-m', { name: 'Kurta M' }),
  piece('kurta-l', { name: 'Kurta L', stockBase: '4', avgCostBase: '500' }),
  piece('scarf', { name: 'Scarf', sku: 'SCARF-01', avgCostBase: '120' }),
  // Weighed, no count unit: a scan can't say how much one is.
  {
    id: 'saffron',
    businessId: 'r-1',
    name: 'Saffron',
    category: 'spices',
    stockBase: '100',
    avgCostBase: '1',
    sku: 'SAF',
  },
  piece('their-kurta', { businessId: 'r-2', sku: 'THEIRS' }),
];
const RECIPES = [
  {
    id: 'rec-m',
    businessId: 'r-1',
    ownerType: 'catalog_option' as const,
    menuItemId: 'style-kurta',
    optionId: 'v-m',
    mode: 'base' as const,
    lines: [{ inventoryItemId: 'kurta-m', qtyBase: '1' }],
  },
  {
    id: 'rec-l',
    businessId: 'r-1',
    ownerType: 'catalog_option' as const,
    menuItemId: 'style-kurta',
    optionId: 'v-l',
    mode: 'base' as const,
    lines: [{ inventoryItemId: 'kurta-l', qtyBase: '1' }],
  },
  // XL links two stock items: not one, so it isn't countable by scan.
  {
    id: 'rec-xl',
    businessId: 'r-1',
    ownerType: 'catalog_option' as const,
    menuItemId: 'style-kurta',
    optionId: 'v-xl',
    mode: 'base' as const,
    lines: [
      { inventoryItemId: 'kurta-m', qtyBase: '1' },
      { inventoryItemId: 'kurta-l', qtyBase: '1' },
    ],
  },
];

const count = (over: Record<string, unknown> = {}) => ({
  id: 'cnt-1',
  businessId: 'r-1',
  number: 3,
  type: 'full',
  status: 'counting',
  blind: true,
  scope: {},
  notes: null,
  startedById: MANAGER.userId,
  startedBy: MANAGER.name,
  startedAt: new Date('2026-10-26T09:00:00Z'),
  idempotencyKey: 'start-3',
  ...over,
});
const line = (inventoryItemId: string, countId = 'cnt-1') => ({
  id: `line-${inventoryItemId}`,
  businessId: 'r-1',
  countId,
  inventoryItemId,
});

function setup(
  opts: {
    settings?: Record<string, unknown>;
    countOver?: Record<string, unknown>;
    lines?: string[];
  } = {},
) {
  const db = createFakeStockDb({
    items: ITEMS,
    recipes: structuredClone(RECIPES),
    restaurants: [
      {
        id: 'r-1',
        enabledFeatures: ['inventory'],
        settings: { inventory: opts.settings ?? {} },
      },
    ],
    businessUsers: [
      { businessId: 'r-1', userId: STAFF.userId, role: 'staff' },
      { businessId: 'r-1', userId: MANAGER.userId, role: 'manager' },
      { businessId: 'r-1', userId: OWNER.userId, role: 'restaurant_owner' },
    ],
    stockCounts: [count(opts.countOver)],
    stockCountLines: (
      opts.lines ?? ['kurta-m', 'kurta-l', 'scarf', 'saffron']
    ).map((id) => line(id)),
  });
  const events = { emit: jest.fn() };
  const recompute = jest.fn().mockResolvedValue([]);
  const service = new CountService(
    db.client,
    { recompute } as never,
    events as never,
  );
  return { db, service };
}

const errorOf = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );
  return {
    status: (e as { getStatus?: () => number }).getStatus?.(),
    body: (e as { getResponse?: () => any }).getResponse?.(),
  };
};

const lookup = readByCode as jest.Mock;
const pricingMenu = readPricingMenu as jest.Mock;
const ensureLinks = ensureBrandVariantStock as jest.Mock;
let keyN = 0;
const key = () => `scan-key-${++keyN}`;

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });
  lookup.mockReset();
  pricingMenu.mockReset();
  pricingMenu.mockImplementation(
    async (_db: unknown, businessId: string, ids: string[]) => ({
      items: businessId === 'r-1' && ids.includes(KURTA.id) ? [KURTA] : [],
    }),
  );
  ensureLinks.mockReset();
  ensureLinks.mockResolvedValue({
    linked: 0,
    inventoryItemIds: [],
    menuItemIds: [],
  });
  lookup.mockImplementation(
    async (_db: unknown, businessId: string, code: string) => {
      if (businessId !== 'r-1') return undefined;
      const v = KURTA.variants.find(
        (x) => x.barcode === code || x.sku === code,
      );
      return v ? { item: KURTA, variantId: v.id } : undefined;
    },
  );
});
afterEach(() => jest.useRealTimers());

const lineOf = (t: ReturnType<typeof setup>, id: string) =>
  t.db.countLines.find((l) => l.inventoryItemId === id)!;

// ── Resolving a scan ─────────────────────────────────────────────────

describe('CountService.scan: resolving the code', () => {
  it('a variant barcode counts one piece on its linked stock item, by zone', async () => {
    const t = setup();
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: '2000000000015', zone: '  Rack   A ', idempotencyKey: key() },
      STAFF,
    );
    expect(res.label).toBe('Kurta · M');
    expect(res.scan).toMatchObject({
      inventoryItemId: 'kurta-m',
      zone: 'Rack A',
      qtyBase: '1.000',
      code: '2000000000015',
      variantId: 'v-m',
    });
    expect(res.line).toMatchObject({
      inventoryItemId: 'kurta-m',
      countedBase: '1.000',
      scannedBase: '1.000',
      countedBy: 'Sam',
      countedAt: NOW.toISOString(),
      zones: [{ zone: 'Rack A', qtyBase: '1.000', scans: 1 }],
    });
    expect(res).toMatchObject({ lineCount: 4, countedCount: 1 });
    // Tenant: the lookup and the recipe read are this business's.
    expect(lookup).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      '2000000000015',
    );
    expect(t.db.scans[0]).toMatchObject({
      businessId: 'r-1',
      countId: 'cnt-1',
      countedById: STAFF.userId,
    });
    // No name copy on the scan row.
    expect(t.db.scans[0]).not.toHaveProperty('countedBy');
  });

  it('a variant SKU works like its barcode', async () => {
    const t = setup();
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', idempotencyKey: key() },
      STAFF,
    );
    expect(res.scan.inventoryItemId).toBe('kurta-l');
    expect(res.label).toBe('Kurta · L');
  });

  it("a code that isn't a catalog code falls back to the stock item's own SKU", async () => {
    const t = setup();
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'SCARF-01', idempotencyKey: key() },
      STAFF,
    );
    expect(res.scan).toMatchObject({
      inventoryItemId: 'scarf',
      variantId: null,
    });
    expect(res.label).toBe('Scarf');
  });

  it('an unknown code → 404 STOCK_AUDIT_CODE_NOT_FOUND, nothing written', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'NOPE', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e).toMatchObject({
      status: 404,
      body: { code: 'STOCK_AUDIT_CODE_NOT_FOUND', details: { code: 'NOPE' } },
    });
    expect(t.db.scans).toHaveLength(0);
  });

  it("another business's stock item SKU is not found here", async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'THEIRS', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e.body.code).toBe('STOCK_AUDIT_CODE_NOT_FOUND');
  });

  it('a variant linked to two stock items → 422 STOCK_AUDIT_NO_STOCK_LINK', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: '2000000000039', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'STOCK_AUDIT_NO_STOCK_LINK',
        details: { item: 'Kurta · XL' },
      },
    });
  });

  it('an item not on this count → 422 STOCK_AUDIT_NOT_ON_COUNT', async () => {
    const t = setup({ lines: ['kurta-m'] });
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-L', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'STOCK_AUDIT_NOT_ON_COUNT',
        details: { inventoryItemId: 'kurta-l', item: 'Kurta · L' },
      },
    });
    expect(t.db.scans).toHaveLength(0);
  });

  it('a weighed item with no count unit → 422 STOCK_AUDIT_NOT_PIECES', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'SAF', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e.body.code).toBe('STOCK_AUDIT_NOT_PIECES');
  });

  it('a code and an item id together, or neither → 422 COUNT_LINE_INVALID', async () => {
    const t = setup();
    for (const body of [
      { code: 'KUR-M', inventoryItemId: 'kurta-m', qty: -1 },
      {},
    ]) {
      const e = await errorOf(
        t.service.scan(
          'r-1',
          'cnt-1',
          { ...body, idempotencyKey: key() },
          STAFF,
        ),
      );
      expect(e.body.code).toBe('COUNT_LINE_INVALID');
    }
  });
});

// ── Several devices and zones ──────────────────────────────────────────

describe('CountService.scan: devices and zones merge', () => {
  it('two people in two zones add up on one line; each zone keeps its own tally', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack A', idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack A', idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Store room', qty: 3, idempotencyKey: key() },
      STAFF_2,
    );
    // The same label typed on another device is the same zone.
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: '2000000000015', zone: ' Rack  A ', idempotencyKey: key() },
      STAFF_2,
    );
    expect(res.line).toMatchObject({
      countedBase: '6.000',
      scannedBase: '6.000',
      countedBy: 'Rita',
      zones: [
        { zone: 'Rack A', qtyBase: '3.000', scans: 3 },
        { zone: 'Store room', qtyBase: '3.000', scans: 1 },
      ],
    });
    expect(lineOf(t, 'kurta-m').scannedBase).toBe('6.000');
  });

  it('a typed entry adds to the scans; clearing it leaves the scans counted', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 4, idempotencyKey: key() },
      STAFF,
    );
    const typed = await t.service.saveLines(
      'r-1',
      'cnt-1',
      {
        lines: [
          { inventoryItemId: 'kurta-m', entry: [{ unit: 'piece', qty: 2 }] },
        ],
      },
      STAFF,
    );
    expect(typed.lines[0]).toMatchObject({
      countedBase: '6.000',
      scannedBase: '4.000',
    });
    // A scan after typing keeps the typed part.
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      STAFF,
    );
    expect(res.line).toMatchObject({
      countedBase: '7.000',
      scannedBase: '5.000',
    });
    const cleared = await t.service.saveLines(
      'r-1',
      'cnt-1',
      { lines: [{ inventoryItemId: 'kurta-m', entry: [] }] },
      STAFF,
    );
    expect(cleared.lines[0]).toMatchObject({
      countedBase: '5.000',
      countedEntry: null,
      scannedBase: '5.000',
    });
  });

  it('a take-back stays inside its zone: more than the zone scanned → 422 STOCK_AUDIT_BELOW_ZERO', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack A', qty: 2, idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack B', qty: 5, idempotencyKey: key() },
      STAFF,
    );
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        {
          inventoryItemId: 'kurta-m',
          zone: 'Rack A',
          qty: -3,
          idempotencyKey: key(),
        },
        STAFF,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'STOCK_AUDIT_BELOW_ZERO',
        details: { zone: 'Rack A', scannedBase: '2.000' },
      },
    });
    expect(lineOf(t, 'kurta-m').scannedBase).toBe('7.000');
  });

  it('taking back every scan with nothing typed leaves the line not counted (never zero)', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      STAFF,
    );
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { inventoryItemId: 'kurta-m', qty: -1, idempotencyKey: key() },
      STAFF,
    );
    expect(res.scan.qtyBase).toBe('-1.000');
    expect(res.line).toMatchObject({
      countedBase: null,
      countedAt: null,
      scannedBase: '0.000',
      zones: [],
    });
    expect(res.countedCount).toBe(0);
  });

  it('picking an item from the list only takes back (positive qty → 422)', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { inventoryItemId: 'kurta-m', qty: 2, idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e.body.code).toBe('COUNT_LINE_INVALID');
  });
});

// ── Idempotency ───────────────────────────────────────────────────────

describe('CountService.scan: one attempt key counts once', () => {
  it('a retried scan replays the first: one row, the line moved once', async () => {
    const t = setup();
    const k = key();
    const first = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'A', idempotencyKey: k },
      STAFF,
    );
    const again = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'A', idempotencyKey: k },
      STAFF,
    );
    expect(again.idempotentReplay).toBe(true);
    expect(again.scan.id).toBe(first.scan.id);
    expect(t.db.scans).toHaveLength(1);
    expect(lineOf(t, 'kurta-m').scannedBase).toBe('1.000');
  });

  it('the same key with another zone, quantity or code → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const t = setup();
    const k = key();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'A', idempotencyKey: k },
      STAFF,
    );
    for (const body of [
      { code: 'KUR-M', zone: 'B' },
      { code: 'KUR-M', zone: 'A', qty: 2 },
      { code: 'KUR-L', zone: 'A' },
    ]) {
      const e = await errorOf(
        t.service.scan('r-1', 'cnt-1', { ...body, idempotencyKey: k }, STAFF),
      );
      expect(e).toMatchObject({
        status: 409,
        body: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
    }
    expect(t.db.scans).toHaveLength(1);
  });

  it('two sends of one key racing: the loser replays the winner', async () => {
    const t = setup();
    const k = key();
    // The loser read no prior row, then hit the unique index on insert.
    const realFind = t.db.client.stockCountScan.findFirst;
    let calls = 0;
    t.db.client.stockCountScan.findFirst = jest.fn(async (args: any) =>
      ++calls === 1 ? null : realFind(args),
    );
    t.db.scans.push({
      id: 'scan-winner',
      businessId: 'r-1',
      countId: 'cnt-1',
      lineId: 'line-kurta-m',
      inventoryItemId: 'kurta-m',
      zone: '',
      qtyBase: '1',
      code: 'KUR-M',
      variantId: 'v-m',
      countedById: STAFF.userId,
      idempotencyKey: k,
      qty: 1,
      createdAt: NOW,
    });
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: k },
      STAFF,
    );
    expect(res).toMatchObject({
      idempotentReplay: true,
      scan: { id: 'scan-winner' },
    });
    expect(t.db.scans).toHaveLength(1);
  });
});

// ── Roles, status, tenant, blind ───────────────────────────────────────

describe('CountService.scan: who and when', () => {
  it('ACCOUNTANT → 403 ROLE_REQUIRED', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-M', idempotencyKey: key() },
        ACCOUNTANT,
      ),
    );
    expect(e).toMatchObject({ status: 403, body: { code: 'ROLE_REQUIRED' } });
  });

  it("another business's count id → 404, nothing written", async () => {
    const t = setup();
    const e = await errorOf(
      t.service.scan(
        'r-2',
        'cnt-1',
        { code: 'THEIRS', idempotencyKey: key() },
        MANAGER,
      ),
    );
    expect(e.status).toBe(404);
    expect(t.db.scans).toHaveLength(0);
  });

  it('a posted count takes no scans (409 COUNT_STATUS_CHANGED)', async () => {
    const t = setup({ countOver: { status: 'posted' } });
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-M', idempotencyKey: key() },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 409,
      body: { code: 'COUNT_STATUS_CHANGED' },
    });
  });

  it("a submitted count: STAFF can't scan, a manager can correct by scan", async () => {
    const t = setup({ countOver: { status: 'submitted' } });
    const e = await errorOf(
      t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-M', idempotencyKey: key() },
        STAFF,
      ),
    );
    expect(e.body.code).toBe('COUNT_STATUS_CHANGED');
    const ok = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      MANAGER,
    );
    expect(ok.line.countedBase).toBe('1.000');
  });

  it('blind STAFF get the line without expected, variance or cost; a manager gets them', async () => {
    const t = setup();
    const staff = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      STAFF,
    );
    for (const f of [
      'expectedBase',
      'varianceBase',
      'varianceValue',
      'unitCostBase',
      'bandBase',
    ]) {
      expect(staff.line).not.toHaveProperty(f);
    }
    const mgr = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      MANAGER,
    );
    expect(mgr.line).toMatchObject({
      expectedBase: '10.000',
      countedBase: '2.000',
      varianceBase: '-8.000',
      varianceValue: '-3600.00',
    });
  });
});

// ── Start by style ─────────────────────────────────────────────────────

describe('CountService.start: a cycle count by style', () => {
  it("counts each variant's linked stock item of the styles picked", async () => {
    const t = setup();
    const { count: c } = await t.service.start(
      'r-1',
      {
        type: 'cycle',
        scope: { styleIds: ['style-kurta'] },
        idempotencyKey: 'start-style',
      },
      MANAGER,
    );
    expect(c.scope).toEqual({ styleIds: ['style-kurta'] });
    expect(
      t.db.countLines
        .filter((l) => l.countId === c.id)
        .map((l) => l.inventoryItemId)
        .sort(),
    ).toEqual(['kurta-l', 'kurta-m']);
  });

  it('a style with no linked variant alone → 422 COUNT_SCOPE_EMPTY', async () => {
    const t = setup();
    const e = await errorOf(
      t.service.start(
        'r-1',
        {
          type: 'cycle',
          scope: { styleIds: ['style-ghost'] },
          idempotencyKey: 'start-ghost',
        },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: { code: 'COUNT_SCOPE_EMPTY' },
    });
  });
});

// ── Count → variance → approve ─────────────────────────────────────────

describe('CountService.post after a scan count', () => {
  async function scanned(t: ReturnType<typeof setup>) {
    // Kurta M: 10 on the books, 8 on the rails (2 short, ₹450 each).
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack A', qty: 5, idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Rack B', qty: 3, idempotencyKey: key() },
      STAFF_2,
    );
    // Kurta L: 4 on the books, 4 found: no variance.
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 4, idempotencyKey: key() },
      STAFF,
    );
  }

  it('posts the variance at the average cost with its reason, and enqueues one stock_adjustment', async () => {
    const t = setup();
    await scanned(t);
    const review = await t.service.get('r-1', 'cnt-1', MANAGER);
    const m = review.lines.find((l) => l.inventoryItemId === 'kurta-m')!;
    expect(m).toMatchObject({
      expectedBase: '10.000',
      countedBase: '8.000',
      varianceBase: '-2.000',
      varianceValue: '-900.00',
      withinTolerance: false,
    });
    expect(review).toMatchObject({ canPost: true, needsOwnerApproval: false });

    const { count: posted } = await t.service.post(
      'r-1',
      'cnt-1',
      {
        reasons: [{ inventoryItemId: 'kurta-m', reasonCode: 'damaged' }],
        idempotencyKey: 'post-1',
      },
      MANAGER,
    );
    expect(posted).toMatchObject({
      status: 'posted',
      varianceValue: '-900.00',
    });
    expect(t.db.stockOf('kurta-m')).toBe('8.000');
    expect(t.db.stockOf('kurta-l')).toBe('4.000');
    const rows = t.db.ledger.filter((r) => r.kind === 'count_variance');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      businessId: 'r-1',
      inventoryItemId: 'kurta-m',
      qtyBase: expect.anything(),
      reasonCode: 'damaged',
      sourceType: 'count_line',
      idempotencyKey: 'count:cnt-1:kurta-m',
    });
    expect(String(rows[0].qtyBase)).toMatch(/^-2(\.0+)?$/);
    expect(t.db.outbox).toEqual([
      {
        businessId: 'r-1',
        docType: 'stock_adjustment',
        docId: 'cnt-1',
        version: 1,
      },
    ]);

    // A replay posts nothing more and enqueues nothing more.
    const again = await t.service.post(
      'r-1',
      'cnt-1',
      {
        reasons: [{ inventoryItemId: 'kurta-m', reasonCode: 'damaged' }],
        idempotencyKey: 'post-1',
      },
      MANAGER,
    );
    expect(again.idempotentReplay).toBe(true);
    expect(t.db.ledger.filter((r) => r.kind === 'count_variance')).toHaveLength(
      1,
    );
    expect(t.db.outbox).toHaveLength(1);
  });

  it('the new reason codes are accepted (expired, found, data_error)', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 11, idempotencyKey: key() },
      STAFF,
    );
    const { count: posted } = await t.service.post(
      'r-1',
      'cnt-1',
      {
        reasons: [{ inventoryItemId: 'kurta-m', reasonCode: 'found' }],
        idempotencyKey: 'post-f',
      },
      MANAGER,
    );
    expect(posted.varianceValue).toBe('450.00');
    expect(t.db.stockOf('kurta-m')).toBe('11.000');
  });

  it('a count with no variance posts but enqueues no accounting row', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 4, idempotencyKey: key() },
      STAFF,
    );
    await t.service.post(
      'r-1',
      'cnt-1',
      { reasons: [], idempotencyKey: 'post-0' },
      MANAGER,
    );
    expect(t.db.outbox).toEqual([]);
  });

  describe('owner approval above the threshold (gross value)', () => {
    it('a manager → 403 STOCK_AUDIT_APPROVAL_REQUIRED and nothing is written; the review says so', async () => {
      const t = setup({ settings: { countApprovalThreshold: 500 } });
      await scanned(t);
      const review = await t.service.get('r-1', 'cnt-1', MANAGER);
      expect(review).toMatchObject({
        canPost: false,
        postBlockedCode: 'STOCK_AUDIT_APPROVAL_REQUIRED',
        needsOwnerApproval: true,
      });
      const e = await errorOf(
        t.service.post(
          'r-1',
          'cnt-1',
          {
            reasons: [
              { inventoryItemId: 'kurta-m', reasonCode: 'theft_suspected' },
            ],
            idempotencyKey: 'post-m',
          },
          MANAGER,
        ),
      );
      expect(e).toMatchObject({
        status: 403,
        body: {
          code: 'STOCK_AUDIT_APPROVAL_REQUIRED',
          details: { threshold: 500 },
        },
      });
      expect(
        t.db.ledger.filter((r) => r.kind === 'count_variance'),
      ).toHaveLength(0);
      expect(t.db.stockOf('kurta-m')).toBe('10.000');
      expect(t.db.outbox).toEqual([]);
      expect(t.db.counts[0].status).toBe('counting');
    });

    it('the owner posts it', async () => {
      const t = setup({ settings: { countApprovalThreshold: 500 } });
      await scanned(t);
      const owner = await t.service.get('r-1', 'cnt-1', OWNER);
      expect(owner).toMatchObject({ canPost: true, needsOwnerApproval: true });
      const { count: posted } = await t.service.post(
        'r-1',
        'cnt-1',
        {
          reasons: [
            { inventoryItemId: 'kurta-m', reasonCode: 'theft_suspected' },
          ],
          idempotencyKey: 'post-o',
        },
        OWNER,
      );
      expect(posted.status).toBe('posted');
      expect(t.db.outbox).toHaveLength(1);
    });

    it('a shortage hidden behind a surplus still counts: net ₹0, gross ₹1,800 > ₹1,000', async () => {
      const t = setup({ settings: { countApprovalThreshold: 1000 } });
      // Kurta M 2 short (−₹900), Scarf: books 10, found 17.5 → +7.5 × ₹120 = +₹900.
      await t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-M', qty: 8, idempotencyKey: key() },
        STAFF,
      );
      await t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'KUR-L', qty: 4, idempotencyKey: key() },
        STAFF,
      );
      await t.service.scan(
        'r-1',
        'cnt-1',
        { code: 'SCARF-01', qty: 17, idempotencyKey: key() },
        STAFF,
      );
      await t.service.saveLines(
        'r-1',
        'cnt-1',
        {
          lines: [
            { inventoryItemId: 'scarf', entry: [{ unit: 'piece', qty: 0.5 }] },
          ],
        },
        STAFF,
      );
      const review = await t.service.get('r-1', 'cnt-1', MANAGER);
      expect(review.totals?.varianceValue).toBe('0.00');
      expect(review.postBlockedCode).toBe('STOCK_AUDIT_APPROVAL_REQUIRED');
    });

    it('STAFF never get needsOwnerApproval (a cost-derived flag)', async () => {
      const t = setup({ settings: { countApprovalThreshold: 500 } });
      await scanned(t);
      const staff = await t.service.get('r-1', 'cnt-1', STAFF);
      expect(staff).not.toHaveProperty('needsOwnerApproval');
    });
  });
});

// ── Money-path review follow-ups ───────────────────────────────────────

describe('CountService.scan: the stock link quantity', () => {
  it('a pack-of-6 variant linked at 6 pc counts 6 per scan; a take-back by code takes 6', async () => {
    const t = setup();
    t.db.recipes.find((r) => r.id === 'rec-l')!.lines[0]!.qtyBase = '6';
    const res = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 2, idempotencyKey: key() },
      STAFF,
    );
    expect(res.scan).toMatchObject({ qty: 2, qtyBase: '12.000' });
    const back = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: -1, idempotencyKey: key() },
      STAFF,
    );
    expect(back.scan).toMatchObject({ qty: -1, qtyBase: '-6.000' });
    expect(lineOf(t, 'kurta-l').scannedBase).toBe('6.000');
  });

  it("a retry compares the body as sent, so a changed link can't fail it", async () => {
    const t = setup();
    const k = key();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', idempotencyKey: k },
      STAFF,
    );
    t.db.recipes.find((r) => r.id === 'rec-l')!.lines[0]!.qtyBase = '6';
    const again = await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', idempotencyKey: k },
      STAFF,
    );
    expect(again).toMatchObject({
      idempotentReplay: true,
      scan: { qtyBase: '1.000' },
    });
  });
});

describe('CountService.post: D13 asks everyone who counted the line', () => {
  it("a manager's typed lines stay theirs after someone else's +1/−1: still COUNT_SELF_APPROVAL", async () => {
    const t = setup();
    await t.service.saveLines(
      'r-1',
      'cnt-1',
      {
        lines: [
          { inventoryItemId: 'kurta-m', entry: [{ unit: 'piece', qty: 7 }] },
        ],
      },
      MANAGER,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: -1, idempotencyKey: key() },
      STAFF,
    );
    expect(lineOf(t, 'kurta-m').countedById).toBe(MANAGER.userId);
    const review = await t.service.get('r-1', 'cnt-1', MANAGER);
    expect(review.postBlockedCode).toBe('COUNT_SELF_APPROVAL');
  });

  it("staff scanned most of it and the manager scanned last: the manager isn't alone, posts", async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 5, idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', idempotencyKey: key() },
      MANAGER,
    );
    const review = await t.service.get('r-1', 'cnt-1', MANAGER);
    expect(review).toMatchObject({ canPost: true, postBlockedCode: null });
  });

  it('a manager who scanned every outside line alone is blocked', async () => {
    const t = setup();
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 5, idempotencyKey: key() },
      MANAGER,
    );
    const e = await errorOf(
      t.service.post(
        'r-1',
        'cnt-1',
        {
          reasons: [{ inventoryItemId: 'kurta-m', reasonCode: 'damaged' }],
          idempotencyKey: 'post-alone',
        },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 403,
      body: { code: 'COUNT_SELF_APPROVAL' },
    });
  });
});

describe('CountService.get: stock that moved while a line was being counted', () => {
  it('a sale between the first and the last scan flags the line; none, no flag', async () => {
    const t = setup();
    jest.setSystemTime(new Date('2026-10-26T10:00:00Z'));
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 4, idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 4, idempotencyKey: key() },
      STAFF,
    );
    // A kurta M sells at 10:30; the last M scan is at 11:00.
    t.db.ledger.push({
      id: 'st-sale',
      businessId: 'r-1',
      inventoryItemId: 'kurta-m',
      kind: 'sale',
      qtyBase: '-1',
      performedAt: new Date('2026-10-26T10:30:00Z'),
      value: '0',
    });
    t.db.setStock('kurta-m', '9');
    jest.setSystemTime(new Date('2026-10-26T11:00:00Z'));
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', zone: 'Store room', qty: 5, idempotencyKey: key() },
      STAFF,
    );
    const review = await t.service.get('r-1', 'cnt-1', MANAGER);
    const m = review.lines.find((l) => l.inventoryItemId === 'kurta-m')!;
    const l = review.lines.find((x) => x.inventoryItemId === 'kurta-l')!;
    expect(m.movedWhileCounting).toBe(true);
    expect(l.movedWhileCounting).toBe(false);
    // Blind STAFF never get it.
    const staff = await t.service.get('r-1', 'cnt-1', STAFF);
    expect(staff.lines[0]).not.toHaveProperty('movedWhileCounting');
  });
});

describe('CountService.start: brand variants get their stock link first', () => {
  it('a style with an unlinked brand variant links it before the lines are frozen', async () => {
    const t = setup();
    pricingMenu.mockResolvedValueOnce({
      items: [
        {
          ...KURTA,
          variants: [...KURTA.variants, { id: 'v-s', values: { size: 'S' } }],
        },
      ],
    });
    await t.service.start(
      'r-1',
      {
        type: 'cycle',
        scope: { styleIds: ['style-kurta'] },
        idempotencyKey: 'start-brand',
      },
      MANAGER,
    );
    expect(ensureLinks).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      [{ itemId: 'style-kurta', variantId: 'v-s' }],
      MANAGER.userId,
    );
  });

  it('every variant already linked: nothing to link', async () => {
    const t = setup();
    await t.service.start(
      'r-1',
      {
        type: 'cycle',
        scope: { styleIds: ['style-kurta'] },
        idempotencyKey: 'start-linked',
      },
      MANAGER,
    );
    expect(ensureLinks).not.toHaveBeenCalled();
  });
});

describe('CountService.post: the owner-approval threshold boundary', () => {
  async function shortTwo(t: ReturnType<typeof setup>) {
    // Kurta M 2 short at ₹450 = gross ₹900; L matches.
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 8, idempotencyKey: key() },
      STAFF,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 4, idempotencyKey: key() },
      STAFF,
    );
  }
  const post = (t: ReturnType<typeof setup>, k: string) =>
    t.service.post(
      'r-1',
      'cnt-1',
      {
        reasons: [{ inventoryItemId: 'kurta-m', reasonCode: 'damaged' }],
        idempotencyKey: k,
      },
      MANAGER,
    );

  it('gross exactly at the threshold: a manager posts', async () => {
    const t = setup({ settings: { countApprovalThreshold: 900 } });
    await shortTwo(t);
    expect((await post(t, 'p-900')).count.status).toBe('posted');
  });

  it('a paisa over: refused', async () => {
    const t = setup({ settings: { countApprovalThreshold: 899 } });
    await shortTwo(t);
    const e = await errorOf(post(t, 'p-899'));
    expect(e.body.code).toBe('STOCK_AUDIT_APPROVAL_REQUIRED');
  });

  it('threshold 0 (off): a manager posts any size', async () => {
    const t = setup({ settings: { countApprovalThreshold: 0 } });
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 1, idempotencyKey: key() },
      STAFF,
    );
    expect((await post(t, 'p-0')).count.status).toBe('posted');
  });

  it('a correction on a submitted count that lifts the gross over the line is refused at post', async () => {
    const t = setup({
      settings: { countApprovalThreshold: 1000 },
      countOver: { status: 'submitted' },
    });
    // Counted on the submitted count by the manager and the owner: M 8 (−₹900)…
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 4, idempotencyKey: key() },
      MANAGER,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: 4, idempotencyKey: key() },
      OWNER,
    );
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-L', qty: 4, idempotencyKey: key() },
      OWNER,
    );
    const before = await t.service.get('r-1', 'cnt-1', MANAGER);
    expect(before.postBlockedCode).toBeNull();
    // …then another take-back: M 7 (−₹1,350).
    await t.service.scan(
      'r-1',
      'cnt-1',
      { code: 'KUR-M', qty: -1, idempotencyKey: key() },
      OWNER,
    );
    const e = await errorOf(post(t, 'p-late'));
    expect(e.body.code).toBe('STOCK_AUDIT_APPROVAL_REQUIRED');
  });
});
