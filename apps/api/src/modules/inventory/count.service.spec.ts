// Stock counts end to end on the in-memory stock ledger (inventory-brief
// §5.4, §6.5, §9, BE-INV-13, D13, D19, D20): who may start, enter and post;
// entry conversion to base units; the blind view and the cost shape; and the
// post itself, asserted on the ledger rows it writes and the stock it leaves,
// to the gram and the paisa, for worked examples A, B and D. The pure model
// is in src/lib/inventory/variance.spec.ts; this proves the service feeds it
// the right ledger window and writes what it returns.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { USER_ROLES } from '@ocopus/domain';
import { CountService } from './count.service';
import type { CreateStockCountDto } from './dto';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';
import { COUNT_VARIANCE_ALERT_EVENT } from 'src/lib/events/inventory.events';

const STAFF = { userId: 'u-s', name: 'Sam', role: USER_ROLES.STAFF };
const MANAGER = { userId: 'u-m', name: 'Asha', role: USER_ROLES.MANAGER };
const OWNER = {
  userId: 'u-o',
  name: 'Omar',
  role: USER_ROLES.RESTAURANT_OWNER,
};

const NOW = new Date('2026-10-09T10:00:00Z');
const at = (iso: string) => new Date(iso);
const LAST_COUNT = at('2026-10-01T22:00:00+05:30');

type Seed = Parameters<typeof createFakeStockDb>[0];

/** Paneer, worked example A (§9.3): dairy, 2 % / 50 g. */
const paneer = {
  id: 'paneer',
  restaurantId: 'r-1',
  name: 'Paneer',
  category: 'dairy',
  // 5,000 + 9,850 − 9,650 − 200 − 120 (one sale after the shelf was counted).
  stockBase: '4880',
  avgCostBase: '0.372',
  lastCountedAt: LAST_COUNT,
};
const paneerLedger = () => [
  ledgerRow('paneer', 'receive', '9850', '2026-10-08T09:00:00+05:30'),
  ...Array.from({ length: 60 }, (_, i) =>
    ledgerRow(
      'paneer',
      'sale',
      '-120',
      `2026-10-0${2 + (i % 6)}T13:00:00+05:30`,
    ),
  ),
  ...Array.from({ length: 20 }, () =>
    ledgerRow('paneer', 'sale', '-100', '2026-10-05T20:00:00+05:30'),
  ),
  ...Array.from({ length: 15 }, () =>
    ledgerRow('paneer', 'sale', '-30', '2026-10-06T20:00:00+05:30'),
  ),
  ledgerRow('paneer', 'waste', '-200', '2026-10-07T11:00:00+05:30'),
  // After counted_at: not part of the gap (D20), but it did leave the shelf.
  ledgerRow('paneer', 'sale', '-120', '2026-10-08T23:30:00+05:30'),
  // Before the previous count: outside the usage window.
  ledgerRow('paneer', 'sale', '-5000', '2026-09-25T13:00:00+05:30'),
];

/** Onion, worked example B: 90 % yield, so the sale rows carry the gross. */
const onion = {
  id: 'onion',
  restaurantId: 'r-1',
  name: 'Onion',
  category: 'vegetables',
  stockBase: '6000',
  avgCostBase: '0.040',
  yieldPct: '90',
  lastCountedAt: LAST_COUNT,
};
const onionLedger = () => [
  ledgerRow('onion', 'receive', '20350', '2026-10-02T09:00:00+05:30'),
  ...Array.from({ length: 180 }, () =>
    ledgerRow('onion', 'sale', '-111.111', '2026-10-04T13:00:00+05:30'),
  ),
  ledgerRow('onion', 'sale', '-0.020', '2026-10-04T13:00:00+05:30'),
];

/** Coke cans, worked example D: a beverage, but counted in pieces → band 0. */
const coke = {
  id: 'coke',
  restaurantId: 'r-1',
  name: 'Coke can',
  category: 'beverages',
  kind: 'retail',
  baseUnit: 'pc',
  displayUnit: 'piece',
  stockBase: '46',
  avgCostBase: '28.00',
  lastCountedAt: at('2026-10-01T12:00:00Z'),
  units: [{ name: 'Case', factorBase: '24' }],
};
const cokeLedger = () => [
  ledgerRow('coke', 'sale', '-2', '2026-10-05T12:00:00Z'),
];

/** A rice sack nobody counted on this count. */
const rice = {
  id: 'rice',
  restaurantId: 'r-1',
  name: 'Rice',
  category: 'raw_materials',
  stockBase: '25000',
  avgCostBase: '0.06',
};

function ledgerRow(
  inventoryItemId: string,
  kind: string,
  qtyBase: string,
  iso: string,
) {
  return {
    restaurantId: 'r-1',
    inventoryItemId,
    kind,
    qtyBase,
    performedAt: at(iso),
  };
}

const countRow = (over: Record<string, unknown> = {}) => ({
  id: 'cnt-1',
  restaurantId: 'r-1',
  number: 7,
  type: 'full',
  status: 'submitted',
  blind: true,
  scope: {},
  notes: null,
  startedById: MANAGER.userId,
  startedBy: MANAGER.name,
  startedAt: at('2026-10-08T21:00:00+05:30'),
  idempotencyKey: 'start-7',
  ...over,
});

const counted = (
  inventoryItemId: string,
  countedBase: string,
  iso: string,
  by: { userId: string; name: string } = STAFF,
) => ({
  id: `line-${inventoryItemId}`,
  restaurantId: 'r-1',
  countId: 'cnt-1',
  inventoryItemId,
  countedBase,
  countedEntry: [{ unit: 'g', qty: countedBase }],
  countedById: by.userId,
  countedBy: by.name,
  countedAt: at(iso),
});
const uncounted = (inventoryItemId: string) => ({
  id: `line-${inventoryItemId}`,
  restaurantId: 'r-1',
  countId: 'cnt-1',
  inventoryItemId,
});

function setup(
  seed: Seed & { inventorySettings?: Record<string, unknown> } = {},
) {
  const { inventorySettings, ...rest } = seed;
  const db = createFakeStockDb({
    restaurants: [
      {
        id: 'r-1',
        enabledFeatures: ['inventory'],
        settings: { inventory: inventorySettings ?? {} },
      },
    ],
    businessUsers: [
      { restaurantId: 'r-1', userId: STAFF.userId, role: 'staff' },
      { restaurantId: 'r-1', userId: MANAGER.userId, role: 'manager' },
      { restaurantId: 'r-1', userId: OWNER.userId, role: 'restaurant_owner' },
    ],
    ...rest,
  });
  const c = db.client;
  // Track whether a call happens inside the post transaction.
  let inTx = false;
  const tx = c.$transaction;
  c.$transaction = jest.fn(async (arg: any, opts?: unknown) => {
    inTx = true;
    try {
      return await tx(arg, opts);
    } finally {
      inTx = false;
    }
  });
  const emitted: Array<{ event: string; payload: any; inTx: boolean }> = [];
  const events = {
    emit: jest.fn((event: string, payload: unknown) => {
      emitted.push({ event, payload, inTx });
      return true;
    }),
  };
  const recompute = jest.fn().mockResolvedValue([]);
  const service = new CountService(c, { recompute } as never, events as never);
  return { db, c, service, events, emitted, recompute };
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

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });
});
afterEach(() => jest.useRealTimers());

// ── start ─────────────────────────────────────────────────────────────

describe('CountService.start', () => {
  const items = [
    paneer,
    onion,
    coke,
    { ...rice, isActive: false, id: 'old-rice' },
    { ...rice, id: 'water', trackStock: false },
    { ...rice, id: 'their-paneer', restaurantId: 'r-2' },
  ];

  it('STAFF → 403 ROLE_REQUIRED and no count is created', async () => {
    const t = setup({ items });
    const e = await errorOf(
      t.service.start('r-1', { type: 'full', idempotencyKey: 'k-1' }, STAFF),
    );
    expect(e).toMatchObject({ status: 403, body: { code: 'ROLE_REQUIRED' } });
    expect(t.db.counts).toHaveLength(0);
  });

  it('a full count freezes every active tracked item of this business into lines', async () => {
    const t = setup({ items });
    const { count } = await t.service.start(
      'r-1',
      { type: 'full', idempotencyKey: 'k-1' },
      MANAGER,
    );
    expect(count).toMatchObject({
      number: 1,
      status: 'counting',
      lineCount: 3,
    });
    expect(t.db.countLines.map((l) => l.inventoryItemId).sort()).toEqual([
      'coke',
      'onion',
      'paneer',
    ]);
    expect(t.db.countLines.every((l) => l.restaurantId === 'r-1')).toBe(true);
  });

  it.each([
    ['an unknown id', 'ghost'],
    ['an archived item', 'old-rice'],
    ['an untracked item', 'water'],
    ["another business's item", 'their-paneer'],
  ])('spot with %s → 422 COUNT_SCOPE_INVALID', async (_label, id) => {
    const t = setup({ items });
    const e = await errorOf(
      t.service.start(
        'r-1',
        {
          type: 'spot',
          scope: { itemIds: ['paneer', id] },
          idempotencyKey: 'k-1',
        },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: { code: 'COUNT_SCOPE_INVALID' },
    });
    expect(t.db.counts).toHaveLength(0);
  });

  it('spot with no items → 422 COUNT_SCOPE_INVALID', async () => {
    const t = setup({ items });
    const e = await errorOf(
      t.service.start(
        'r-1',
        { type: 'spot', scope: { itemIds: [] }, idempotencyKey: 'k-1' },
        MANAGER,
      ),
    );
    expect(e.body).toMatchObject({ code: 'COUNT_SCOPE_INVALID' });
  });

  it('a scope that matches nothing → 422 COUNT_SCOPE_EMPTY', async () => {
    const t = setup({ items });
    const e = await errorOf(
      t.service.start(
        'r-1',
        {
          type: 'cycle',
          scope: { categories: ['seafood'] },
          idempotencyKey: 'k-1',
        },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: { code: 'COUNT_SCOPE_EMPTY' },
    });
    expect(t.db.counts).toHaveLength(0);
  });

  it('a retry with the same idempotencyKey returns the same count, once', async () => {
    const t = setup({ items });
    const dto: CreateStockCountDto = {
      type: 'cycle',
      scope: { categories: ['dairy'] },
      idempotencyKey: 'k-1',
    };
    const first = await t.service.start('r-1', dto, MANAGER);
    const again = await t.service.start('r-1', dto, MANAGER);
    expect(again.idempotentReplay).toBe(true);
    expect(first.idempotentReplay).toBeUndefined();
    expect(again.count.id).toBe(first.count.id);
    expect(t.db.counts).toHaveLength(1);
    expect(t.db.countLines.map((l) => l.inventoryItemId)).toEqual(['paneer']);
  });
});

// ── saveLines ─────────────────────────────────────────────────────────

describe('CountService.saveLines', () => {
  const seed = (status = 'counting') => ({
    items: [coke, paneer],
    stockCounts: [countRow({ status })],
    stockCountLines: [uncounted('coke'), uncounted('paneer')],
  });
  const entry = (...parts: Array<[string, number]>) => ({
    lines: [
      {
        inventoryItemId: 'coke',
        entry: parts.map(([unit, qty]) => ({ unit, qty })),
      },
    ],
  });
  const cokeLine = (t: ReturnType<typeof setup>) =>
    t.db.countLines.find((l) => l.inventoryItemId === 'coke')!;

  it("converts each part with the item's own units: 1 Case (24 pc) + 22 piece = 46", async () => {
    const t = setup(seed());
    const res = await t.service.saveLines(
      'r-1',
      'cnt-1',
      entry(['Case', 1], ['piece', 22]),
      STAFF,
    );
    expect(cokeLine(t)).toMatchObject({
      countedBase: '46.000',
      countedEntry: [
        { unit: 'Case', qty: '1' },
        { unit: 'piece', qty: '22' },
      ],
      countedById: STAFF.userId,
      countedBy: STAFF.name,
      countedAt: NOW,
    });
    expect(res).toMatchObject({ lineCount: 2, countedCount: 1 });
    expect(res.lines[0]).toMatchObject({ countedBase: '46.000' });
  });

  it('a unit outside the item family → 422 UNIT_INCOMPATIBLE, nothing saved', async () => {
    const t = setup(seed());
    const e = await errorOf(
      t.service.saveLines('r-1', 'cnt-1', entry(['kg', 2]), STAFF),
    );
    expect(e.body).toMatchObject({ code: 'UNIT_INCOMPATIBLE' });
    expect(cokeLine(t).countedBase).toBeNull();
  });

  it('resending the same entry keeps the original countedAt (D20); a new entry moves it', async () => {
    const t = setup(seed());
    await t.service.saveLines(
      'r-1',
      'cnt-1',
      entry(['Case', 1], ['piece', 22]),
      STAFF,
    );
    const later = new Date(NOW.getTime() + 15 * 60_000);
    jest.setSystemTime(later);
    await t.service.saveLines(
      'r-1',
      'cnt-1',
      entry(['Case', 1], ['piece', 22]),
      STAFF,
    );
    expect(cokeLine(t).countedAt).toEqual(NOW);

    await t.service.saveLines(
      'r-1',
      'cnt-1',
      entry(['Case', 1], ['piece', 21]),
      STAFF,
    );
    expect(cokeLine(t)).toMatchObject({
      countedBase: '45.000',
      countedAt: later,
    });
  });

  it('an empty entry clears the line', async () => {
    const t = setup(seed());
    await t.service.saveLines('r-1', 'cnt-1', entry(['piece', 40]), STAFF);
    const res = await t.service.saveLines('r-1', 'cnt-1', entry(), STAFF);
    expect(cokeLine(t)).toMatchObject({
      countedBase: null,
      countedEntry: null,
      countedById: null,
      countedBy: null,
      countedAt: null,
    });
    expect(res.countedCount).toBe(0);
  });

  it('a line not on the count → 422 COUNT_LINE_INVALID', async () => {
    const t = setup({ ...seed(), items: [coke, paneer, onion] });
    const e = await errorOf(
      t.service.saveLines(
        'r-1',
        'cnt-1',
        {
          lines: [
            { inventoryItemId: 'onion', entry: [{ unit: 'kg', qty: 3 }] },
          ],
        },
        STAFF,
      ),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'COUNT_LINE_INVALID',
        details: { inventoryItemId: 'onion' },
      },
    });
  });

  it('the same item twice in one request → 422 COUNT_LINE_INVALID', async () => {
    const t = setup(seed());
    const line = {
      inventoryItemId: 'coke',
      entry: [{ unit: 'piece', qty: 1 }],
    };
    const e = await errorOf(
      t.service.saveLines('r-1', 'cnt-1', { lines: [line, line] }, STAFF),
    );
    expect(e.body).toMatchObject({ code: 'COUNT_LINE_INVALID' });
    expect(cokeLine(t).countedBase).toBeNull();
  });

  it("STAFF can't edit a submitted count (409 COUNT_STATUS_CHANGED); a manager can", async () => {
    const t = setup(seed('submitted'));
    const e = await errorOf(
      t.service.saveLines('r-1', 'cnt-1', entry(['piece', 40]), STAFF),
    );
    expect(e).toMatchObject({
      status: 409,
      body: { code: 'COUNT_STATUS_CHANGED', details: { status: 'submitted' } },
    });
    expect(cokeLine(t).countedBase).toBeNull();

    await t.service.saveLines('r-1', 'cnt-1', entry(['piece', 40]), MANAGER);
    expect(cokeLine(t)).toMatchObject({
      countedBase: '40.000',
      countedById: MANAGER.userId,
    });
  });

  it('a posted count takes no edits, even from a manager', async () => {
    const t = setup(seed('posted'));
    const e = await errorOf(
      t.service.saveLines('r-1', 'cnt-1', entry(['piece', 40]), MANAGER),
    );
    expect(e).toMatchObject({
      status: 409,
      body: { code: 'COUNT_STATUS_CHANGED' },
    });
  });

  it("another business's count id is 404, not an edit", async () => {
    const t = setup(seed());
    const e = await errorOf(
      t.service.saveLines('r-2', 'cnt-1', entry(['piece', 40]), MANAGER),
    );
    expect(e.status).toBe(404);
    expect(cokeLine(t).countedBase).toBeNull();
  });
});

// ── get: the blind view and the cost shape (D13, D19) ─────────────────

describe('CountService.get', () => {
  const EXPECTED_FIELDS = ['expectedBase', 'varianceBase', 'withinTolerance'];
  const COST_FIELDS = ['unitCostBase', 'varianceValue'];
  const seed = (
    blind: boolean,
    inventorySettings?: Record<string, unknown>,
  ) => ({
    items: [paneer],
    ledger: paneerLedger(),
    stockCounts: [countRow({ status: 'counting', blind })],
    stockCountLines: [counted('paneer', '4780', '2026-10-08T23:00:00+05:30')],
    inventorySettings,
  });

  it('STAFF on a blind count: no expected, variance or cost fields; canSeeExpected false', async () => {
    const t = setup(seed(true));
    const d = await t.service.get('r-1', 'cnt-1', STAFF);
    expect(d.canSeeExpected).toBe(false);
    expect(d).not.toHaveProperty('totals');
    expect(d).not.toHaveProperty('varianceValue');
    const [line] = d.lines;
    expect(line.countedBase).toBe('4780.000');
    for (const f of [
      ...EXPECTED_FIELDS,
      ...COST_FIELDS,
      'usageBase',
      'bandBase',
    ]) {
      expect(line).not.toHaveProperty(f);
    }
    // And STAFF can never post it.
    expect(d).toMatchObject({
      canPost: false,
      postBlockedCode: 'ROLE_REQUIRED',
    });
  });

  it('a manager on the same count sees expected at counted_at, the band and the value', async () => {
    const t = setup(seed(true));
    const d = await t.service.get('r-1', 'cnt-1', MANAGER);
    expect(d.canSeeExpected).toBe(true);
    expect(d.lines[0]).toMatchObject({
      expectedBase: '5000.000',
      usageBase: '9650.000',
      bandBase: '193.000',
      varianceBase: '-220.000',
      withinTolerance: false,
      unitCostBase: '0.372000',
      varianceValue: '-81.84',
      toleranceGroup: 'dairy',
    });
    expect(d.totals).toMatchObject({
      outsideCount: 1,
      varianceValue: '-81.84',
    });
    expect(d).toMatchObject({ canPost: true, postBlockedCode: null });
  });

  it('STAFF on a non-blind count see expected, but never a cost field', async () => {
    const t = setup(seed(false));
    const d = await t.service.get('r-1', 'cnt-1', STAFF);
    expect(d.canSeeExpected).toBe(true);
    expect(d.lines[0]).toMatchObject({
      expectedBase: '5000.000',
      varianceBase: '-220.000',
    });
    for (const f of COST_FIELDS) expect(d.lines[0]).not.toHaveProperty(f);
    expect(d).not.toHaveProperty('varianceValue');
    expect(d.totals).toBeDefined();
    for (const f of ['withinValue', 'outsideValue', 'varianceValue']) {
      expect(d.totals).not.toHaveProperty(f);
    }
  });

  it('blindCountsForStaff off: STAFF see expected even on a count started blind', async () => {
    const t = setup(seed(true, { blindCountsForStaff: false }));
    const d = await t.service.get('r-1', 'cnt-1', STAFF);
    expect(d.canSeeExpected).toBe(true);
    expect(d.lines[0]).not.toHaveProperty('unitCostBase');
  });
});

// ── post ──────────────────────────────────────────────────────────────

describe('CountService.post', () => {
  const exampleA = (over: Seed = {}) => ({
    items: [paneer],
    ledger: paneerLedger(),
    stockCounts: [countRow()],
    stockCountLines: [counted('paneer', '4780', '2026-10-08T23:00:00+05:30')],
    ...over,
  });
  const varianceRows = (t: ReturnType<typeof setup>) =>
    t.db.ledger.filter((r) => r.kind === 'count_variance');

  it('example A without a reason → 422 COUNT_LINE_REASON_REQUIRED and nothing is written', async () => {
    const t = setup(exampleA());
    const before = t.db.ledger.length;
    const e = await errorOf(
      t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-1' }, MANAGER),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'COUNT_LINE_REASON_REQUIRED',
        details: { inventoryItemIds: ['paneer'] },
      },
    });
    expect(t.db.ledger).toHaveLength(before);
    expect(t.db.stockOf('paneer')).toBe('4880.000');
    expect(t.db.counts[0].status).toBe('submitted');
    expect(t.db.countLines[0].expectedBase).toBeNull();
  });

  it('example A with over_portioning: −220 g valued −₹81.84 at the average, stock ends at 4,660 g', async () => {
    const t = setup(exampleA());
    const res = await t.service.post(
      'r-1',
      'cnt-1',
      {
        idempotencyKey: 'post-1',
        reasons: [{ inventoryItemId: 'paneer', reasonCode: 'over_portioning' }],
      },
      MANAGER,
    );

    const rows = varianceRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      restaurantId: 'r-1',
      inventoryItemId: 'paneer',
      kind: 'count_variance',
      qtyBase: '-220.000',
      unitCostBase: '0.372000',
      value: '-81.84',
      withinTolerance: false,
      reasonCode: 'over_portioning',
      approvedById: MANAGER.userId,
      performedById: MANAGER.userId,
      sourceType: 'count_line',
      sourceId: 'line-paneer',
      reference: 'count:7',
      idempotencyKey: 'count:cnt-1:paneer',
      previousStock: '4880.000',
      newStock: '4660.000',
    });
    // 4,780 counted − the 120 g sold after the count = 4,880 now − 220.
    expect(t.db.stockOf('paneer')).toBe('4660.000');

    // The line is frozen with what was posted.
    expect(t.db.countLines[0]).toMatchObject({
      expectedBase: '5000.000',
      usageBase: '9650.000',
      bandBase: '193.000',
      tolerancePct: '2.00',
      varianceBase: '-220.000',
      unitCostBase: '0.372000',
      varianceValue: '-81.84',
      withinTolerance: false,
      reasonCode: 'over_portioning',
    });
    expect(t.db.counts[0]).toMatchObject({
      status: 'posted',
      postedById: MANAGER.userId,
      postKey: 'post-1',
      varianceValue: '-81.84',
      outsideCount: 1,
      ownerNotified: false,
    });
    // The next band starts at the moment the shelf was seen.
    expect(t.db.lastCountedOf('paneer')).toEqual(
      at('2026-10-08T23:00:00+05:30'),
    );
    // Below ₹2,000: no owner alert.
    expect(t.emitted.map((e) => e.event)).not.toContain(
      COUNT_VARIANCE_ALERT_EVENT,
    );
    // The response shows the frozen figures to the manager.
    expect(res.count).toMatchObject({
      status: 'posted',
      varianceValue: '-81.84',
    });
    expect(res.count.lines[0]).toMatchObject({
      expectedBase: '5000.000',
      varianceBase: '-220.000',
      varianceValue: '-81.84',
    });
    expect(res.idempotentReplay).toBeUndefined();
  });

  it('example B (onion, 90 % yield): −350 g is within the 600 g band, posts with no reason at −₹14.00', async () => {
    const t = setup({
      items: [onion],
      ledger: onionLedger(),
      stockCounts: [countRow()],
      stockCountLines: [counted('onion', '5650', '2026-10-08T22:00:00+05:30')],
    });
    await t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-b' }, MANAGER);
    expect(varianceRows(t)).toEqual([
      expect.objectContaining({
        inventoryItemId: 'onion',
        qtyBase: '-350.000',
        value: '-14.00',
        withinTolerance: true,
        reasonCode: null,
        idempotencyKey: 'count:cnt-1:onion',
      }),
    ]);
    expect(t.db.countLines[0]).toMatchObject({
      usageBase: '20000.000',
      bandBase: '600.000',
      withinTolerance: true,
    });
    expect(t.db.stockOf('onion')).toBe('5650.000');
    expect(t.db.counts[0]).toMatchObject({
      outsideCount: 0,
      varianceValue: '-14.00',
    });
  });

  it('example D (Coke, pc base → band 0): −2 pc is outside and needs a reason; posts at −₹56.00', async () => {
    const seed = {
      items: [coke],
      ledger: cokeLedger(),
      stockCounts: [countRow()],
      stockCountLines: [counted('coke', '44', '2026-10-08T12:00:00Z')],
    };
    const t = setup(seed);
    await expect(
      t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-d' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'COUNT_LINE_REASON_REQUIRED' },
    });
    await t.service.post(
      'r-1',
      'cnt-1',
      {
        idempotencyKey: 'post-d',
        reasons: [{ inventoryItemId: 'coke', reasonCode: 'theft_suspected' }],
      },
      MANAGER,
    );
    expect(varianceRows(t)).toEqual([
      expect.objectContaining({
        qtyBase: '-2.000',
        unitCostBase: '28.000000',
        value: '-56.00',
        withinTolerance: false,
        reasonCode: 'theft_suspected',
      }),
    ]);
    expect(t.db.countLines[0]).toMatchObject({ bandBase: '0.000' });
    expect(t.db.stockOf('coke')).toBe('44.000');
  });

  it('A + B + D on one count with an uncounted line: Σ −₹151.84, the uncounted line is skipped', async () => {
    const t = setup({
      items: [paneer, onion, coke, rice],
      ledger: [...paneerLedger(), ...onionLedger(), ...cokeLedger()],
      stockCounts: [countRow()],
      stockCountLines: [
        counted('paneer', '4780', '2026-10-08T23:00:00+05:30'),
        counted('onion', '5650', '2026-10-08T22:00:00+05:30'),
        counted('coke', '44', '2026-10-08T12:00:00Z'),
        uncounted('rice'),
      ],
    });
    await t.service.post(
      'r-1',
      'cnt-1',
      {
        idempotencyKey: 'post-all',
        reasons: [
          { inventoryItemId: 'paneer', reasonCode: 'over_portioning' },
          { inventoryItemId: 'coke', reasonCode: 'theft_suspected' },
        ],
      },
      MANAGER,
    );
    expect(
      varianceRows(t)
        .map((r) => [r.inventoryItemId, r.qtyBase, r.value])
        .sort(),
    ).toEqual([
      ['coke', '-2.000', '-56.00'],
      ['onion', '-350.000', '-14.00'],
      ['paneer', '-220.000', '-81.84'],
    ]);
    expect(t.db.counts[0]).toMatchObject({
      varianceValue: '-151.84',
      outsideCount: 2,
    });
    // Uncounted is never zero: no row, no frozen figures, stock untouched.
    expect(
      t.db.ledger.filter((r) => r.inventoryItemId === 'rice'),
    ).toHaveLength(0);
    expect(
      t.db.countLines.find((l) => l.inventoryItemId === 'rice'),
    ).toMatchObject({
      countedBase: null,
      expectedBase: null,
    });
    expect(t.db.stockOf('rice')).toBe('25000.000');
    expect(t.db.lastCountedOf('rice')).toBeNull();
  });

  it('`other` without a note → 422; with a note it posts and keeps the note', async () => {
    const t = setup(exampleA());
    await expect(
      t.service.post(
        'r-1',
        'cnt-1',
        {
          idempotencyKey: 'post-1',
          reasons: [
            { inventoryItemId: 'paneer', reasonCode: 'other', note: '  ' },
          ],
        },
        MANAGER,
      ),
    ).rejects.toMatchObject({
      response: { code: 'COUNT_LINE_REASON_REQUIRED' },
    });
    expect(varianceRows(t)).toHaveLength(0);
    await t.service.post(
      'r-1',
      'cnt-1',
      {
        idempotencyKey: 'post-1',
        reasons: [
          {
            inventoryItemId: 'paneer',
            reasonCode: 'other',
            note: 'Catering tray',
          },
        ],
      },
      MANAGER,
    );
    expect(varianceRows(t)[0]).toMatchObject({
      reasonCode: 'other',
      reason: 'Catering tray',
    });
  });

  it('posting twice with the same key replays: one set of rows, stock moved once', async () => {
    const t = setup(exampleA());
    const dto = {
      idempotencyKey: 'post-1',
      reasons: [
        { inventoryItemId: 'paneer', reasonCode: 'over_portioning' as const },
      ],
    };
    await t.service.post('r-1', 'cnt-1', dto, MANAGER);
    const again = await t.service.post('r-1', 'cnt-1', dto, MANAGER);
    expect(again.idempotentReplay).toBe(true);
    expect(again.count.status).toBe('posted');
    expect(varianceRows(t)).toHaveLength(1);
    expect(t.db.stockOf('paneer')).toBe('4660.000');
  });

  it('a different key on a posted count → 409 COUNT_STATUS_CHANGED, nothing more written', async () => {
    const t = setup(exampleA());
    const reasons = [
      { inventoryItemId: 'paneer', reasonCode: 'over_portioning' as const },
    ];
    await t.service.post(
      'r-1',
      'cnt-1',
      { idempotencyKey: 'post-1', reasons },
      MANAGER,
    );
    const e = await errorOf(
      t.service.post(
        'r-1',
        'cnt-1',
        { idempotencyKey: 'post-2', reasons },
        MANAGER,
      ),
    );
    expect(e).toMatchObject({
      status: 409,
      body: { code: 'COUNT_STATUS_CHANGED', details: { status: 'posted' } },
    });
    expect(varianceRows(t)).toHaveLength(1);
    expect(t.db.stockOf('paneer')).toBe('4660.000');
  });

  it('STAFF → 403 ROLE_REQUIRED', async () => {
    const t = setup(exampleA());
    await expect(
      t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-1' }, STAFF),
    ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
    expect(varianceRows(t)).toHaveLength(0);
  });

  describe('self-approval (D13)', () => {
    const selfCounted = (over: Seed = {}) =>
      exampleA({
        stockCountLines: [
          counted('paneer', '4780', '2026-10-08T23:00:00+05:30', MANAGER),
        ],
        ...over,
      });
    const reasons = [
      { inventoryItemId: 'paneer', reasonCode: 'over_portioning' as const },
    ];

    it('a manager who entered every outside line, with another MGR+ on the team → 403 COUNT_SELF_APPROVAL', async () => {
      const t = setup(selfCounted());
      const e = await errorOf(
        t.service.post(
          'r-1',
          'cnt-1',
          { idempotencyKey: 'post-1', reasons },
          MANAGER,
        ),
      );
      expect(e).toMatchObject({
        status: 403,
        body: { code: 'COUNT_SELF_APPROVAL' },
      });
      expect(varianceRows(t)).toHaveLength(0);
      expect(t.db.stockOf('paneer')).toBe('4880.000');
      expect(t.db.counts[0].status).toBe('submitted');
      // The review screen says so too.
      const d = await t.service.get('r-1', 'cnt-1', MANAGER);
      expect(d).toMatchObject({
        canPost: false,
        postBlockedCode: 'COUNT_SELF_APPROVAL',
      });
      // Another manager/the owner can post it.
      await t.service.post(
        'r-1',
        'cnt-1',
        { idempotencyKey: 'post-1', reasons },
        OWNER,
      );
      expect(varianceRows(t)[0]).toMatchObject({ approvedById: OWNER.userId });
    });

    it('the same manager posts when no other active MGR+ exists (staff and inactive owners do not count)', async () => {
      const t = setup(
        selfCounted({
          businessUsers: [
            { restaurantId: 'r-1', userId: STAFF.userId, role: 'staff' },
            { restaurantId: 'r-1', userId: MANAGER.userId, role: 'manager' },
            {
              restaurantId: 'r-1',
              userId: OWNER.userId,
              role: 'restaurant_owner',
              status: 'inactive',
            },
            // A manager of another business is not on this team.
            { restaurantId: 'r-2', userId: 'u-x', role: 'manager' },
          ],
        }),
      );
      await t.service.post(
        'r-1',
        'cnt-1',
        { idempotencyKey: 'post-1', reasons },
        MANAGER,
      );
      expect(varianceRows(t)).toHaveLength(1);
      expect(t.db.stockOf('paneer')).toBe('4660.000');
    });

    it('requireApprovalOutsideTolerance off: the manager posts their own count', async () => {
      const t = setup({
        ...selfCounted(),
        inventorySettings: { requireApprovalOutsideTolerance: false },
      });
      await t.service.post(
        'r-1',
        'cnt-1',
        { idempotencyKey: 'post-1', reasons },
        MANAGER,
      );
      expect(varianceRows(t)).toHaveLength(1);
    });

    it('a line counted by someone else among the outside lines lifts the block', async () => {
      const t = setup({
        items: [paneer, coke],
        ledger: [...paneerLedger(), ...cokeLedger()],
        stockCounts: [countRow()],
        stockCountLines: [
          counted('paneer', '4780', '2026-10-08T23:00:00+05:30', MANAGER),
          counted('coke', '44', '2026-10-08T12:00:00Z', STAFF),
        ],
      });
      await t.service.post(
        'r-1',
        'cnt-1',
        {
          idempotencyKey: 'post-1',
          reasons: [
            ...reasons,
            { inventoryItemId: 'coke', reasonCode: 'theft_suspected' },
          ],
        },
        MANAGER,
      );
      expect(varianceRows(t)).toHaveLength(2);
    });
  });

  describe('owner notify', () => {
    // Ghee, never counted: expected 10,000 g, counted 5,000 g at ₹0.50 → −₹2,500.
    const ghee = {
      id: 'ghee',
      restaurantId: 'r-1',
      name: 'Ghee',
      category: 'dairy',
      stockBase: '10000',
      avgCostBase: '0.5',
    };
    const seed = (inventorySettings?: Record<string, unknown>) => ({
      items: [ghee],
      stockCounts: [countRow()],
      stockCountLines: [counted('ghee', '5000', '2026-10-08T23:00:00+05:30')],
      inventorySettings,
    });
    const dto = {
      idempotencyKey: 'post-g',
      reasons: [{ inventoryItemId: 'ghee', reasonCode: 'spillage' as const }],
    };

    it('|Σ value| ≥ ₹2,000 (default): emits inventory.count_variance_alert after commit and sets ownerNotified', async () => {
      const t = setup(seed());
      await t.service.post('r-1', 'cnt-1', dto, MANAGER);
      expect(t.db.counts[0]).toMatchObject({
        ownerNotified: true,
        varianceValue: '-2500.00',
      });
      const alerts = t.emitted.filter(
        (e) => e.event === COUNT_VARIANCE_ALERT_EVENT,
      );
      expect(alerts).toHaveLength(1);
      expect(alerts[0].inTx).toBe(false);
      expect(alerts[0].payload).toMatchObject({
        restaurantId: 'r-1',
        countId: 'cnt-1',
        countNumber: 7,
        varianceValue: '-2500.00',
        postedBy: MANAGER.name,
      });
    });

    it('below the business threshold: no event, ownerNotified false', async () => {
      const t = setup(seed({ ownerNotifyValue: 3000 }));
      await t.service.post('r-1', 'cnt-1', dto, MANAGER);
      expect(t.db.counts[0].ownerNotified).toBe(false);
      expect(t.events.emit).not.toHaveBeenCalledWith(
        COUNT_VARIANCE_ALERT_EVENT,
        expect.anything(),
      );
    });

    it('a replayed post does not alert twice', async () => {
      const t = setup(seed());
      await t.service.post('r-1', 'cnt-1', dto, MANAGER);
      await t.service.post('r-1', 'cnt-1', dto, MANAGER);
      expect(
        t.emitted.filter((e) => e.event === COUNT_VARIANCE_ALERT_EVENT),
      ).toHaveLength(1);
    });
  });
});

describe('CountService.saveLines: an impossible total', () => {
  const seed = () => ({
    items: [coke],
    stockCounts: [countRow({ status: 'counting' })],
    stockCountLines: [uncounted('coke')],
  });
  const save = (t: ReturnType<typeof setup>, qty: number) =>
    t.service.saveLines(
      'r-1',
      'cnt-1',
      { lines: [{ inventoryItemId: 'coke', entry: [{ unit: 'piece', qty }] }] },
      STAFF,
    );

  it('a counted total ≥ 1e10 base units → 422 COUNT_LINE_INVALID (field qty), nothing saved', async () => {
    const t = setup(seed());
    const e = await errorOf(save(t, 1e10));
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'COUNT_LINE_INVALID',
        details: { inventoryItemId: 'coke', field: 'qty' },
      },
    });
    expect(t.db.countLines[0].countedBase).toBeNull();
  });

  it('the same total reached through a unit (Case × 24) is refused too', async () => {
    const t = setup(seed());
    const e = await errorOf(
      t.service.saveLines(
        'r-1',
        'cnt-1',
        {
          lines: [
            {
              inventoryItemId: 'coke',
              entry: [{ unit: 'Case', qty: 416_666_667 }],
            },
          ],
        },
        STAFF,
      ),
    );
    expect(e.body).toMatchObject({ details: { field: 'qty' } });
  });

  it('just under the limit is saved', async () => {
    const t = setup(seed());
    await save(t, 9_999_999_999);
    expect(t.db.countLines[0].countedBase).toBe('9999999999.000');
  });
});

describe('CountService.post: corrections after counted_at are not backed out', () => {
  // Cheese: book 5,000 g. The shelf held 4,800 g at T1 (count A); 100 g sold
  // at T1½; so 4,700 g at T2 (count B). Book now 4,900 g.
  const T1 = '2026-10-08T20:00:00+05:30';
  const T15 = '2026-10-08T21:00:00+05:30';
  const T2 = '2026-10-08T22:00:00+05:30';
  const cheese = {
    id: 'cheese',
    restaurantId: 'r-1',
    name: 'Cheese',
    category: 'dairy',
    stockBase: '4900',
    avgCostBase: '0.5',
    lastCountedAt: LAST_COUNT,
  };
  const line = (
    id: string,
    countId: string,
    countedBase: string,
    iso: string,
  ) => ({
    id,
    restaurantId: 'r-1',
    countId,
    inventoryItemId: 'cheese',
    countedBase,
    countedEntry: [{ unit: 'g', qty: countedBase }],
    countedById: STAFF.userId,
    countedBy: STAFF.name,
    countedAt: at(iso),
  });
  const seed = () => ({
    items: [cheese],
    ledger: [ledgerRow('cheese', 'sale', '-100', T15)],
    stockCounts: [
      countRow(),
      countRow({ id: 'cnt-2', number: 8, idempotencyKey: 'start-8' }),
    ],
    stockCountLines: [
      line('line-a', 'cnt-1', '4800', T1),
      line('line-b', 'cnt-2', '4700', T2),
    ],
  });

  it('B (counted later) posted first, then A: A posts variance 0 and stock stays at the shelf figure', async () => {
    const t = setup(seed());
    await t.service.post(
      'r-1',
      'cnt-2',
      {
        idempotencyKey: 'post-b',
        reasons: [{ inventoryItemId: 'cheese', reasonCode: 'spillage' }],
      },
      MANAGER,
    );
    expect(t.db.stockOf('cheese')).toBe('4700.000');
    expect(t.db.lastCountedOf('cheese')).toEqual(at(T2));

    // A's expected at T1: 4,700 now + the 100 g sold since; B's −200 g
    // correction already describes the same shelf, so it is not backed out.
    await t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-a' }, MANAGER);
    const a = t.db.countLines.find((l) => l.id === 'line-a')!;
    expect(a).toMatchObject({
      expectedBase: '4800.000',
      varianceBase: '0.000',
      withinTolerance: true,
    });
    expect(t.db.ledger.filter((r) => r.kind === 'count_variance')).toHaveLength(
      1,
    );
    expect(t.db.stockOf('cheese')).toBe('4700.000');
    // The earlier count never moves the band start back.
    expect(t.db.lastCountedOf('cheese')).toEqual(at(T2));
  });

  it('a manual adjust after counted_at is not backed out either; a sale is', async () => {
    // Book 4,850 g now: 4,950 at T1, −100 g sale at T1½, −50 g adjust at T2.
    const t = setup({
      ...seed(),
      items: [{ ...cheese, stockBase: '4850' }],
      ledger: [
        ledgerRow('cheese', 'sale', '-100', T15),
        ledgerRow('cheese', 'adjust', '-50', T2),
      ],
      stockCountLines: [line('line-a', 'cnt-1', '4800', T1)],
    });
    const d = await t.service.get('r-1', 'cnt-1', MANAGER);
    // 4,850 + 100 (the sale backed out); the adjust is not: 4,950, not 5,000.
    expect(d.lines[0]).toMatchObject({
      expectedBase: '4950.000',
      varianceBase: '-150.000',
    });
  });
});

describe('CountService.post: a never-counted item is an opening count', () => {
  // Paneer never counted, a year of sales: 50 × 10 kg = 500 kg. At 2 % that
  // would be a 10 kg band; an opening count is held to the 50 g floor.
  const DAY = 86_400_000;
  const neverCounted = {
    id: 'paneer',
    restaurantId: 'r-1',
    name: 'Paneer',
    category: 'dairy',
    stockBase: '20000',
    avgCostBase: '0.372',
    lastCountedAt: null,
  };
  const seed = () => ({
    items: [neverCounted],
    ledger: Array.from({ length: 50 }, (_, i) => ({
      restaurantId: 'r-1',
      inventoryItemId: 'paneer',
      kind: 'sale',
      qtyBase: '-10000',
      performedAt: new Date(Date.UTC(2025, 10, 1) + i * 6 * DAY),
    })),
    stockCounts: [countRow()],
    stockCountLines: [counted('paneer', '11000', '2026-10-08T23:00:00+05:30')],
  });

  it('usage 0, band = the absolute 50 g, so a 9 kg shortfall is outside and needs a reason', async () => {
    const t = setup(seed());
    const d = await t.service.get('r-1', 'cnt-1', MANAGER);
    expect(d.lines[0]).toMatchObject({
      expectedBase: '20000.000',
      usageBase: '0.000',
      bandBase: '50.000',
      varianceBase: '-9000.000',
      withinTolerance: false,
    });
    await expect(
      t.service.post('r-1', 'cnt-1', { idempotencyKey: 'post-1' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'COUNT_LINE_REASON_REQUIRED' },
    });
    expect(t.db.stockOf('paneer')).toBe('20000.000');
  });
});
