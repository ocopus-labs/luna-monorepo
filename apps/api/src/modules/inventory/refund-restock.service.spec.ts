// Refund restock (inventory-brief §8, BE-INV-19) on the in-memory stock
// ledger: a refund puts stock items back at the cost the sale took (not
// today's average), keyed per refund/line/item so a retry never restocks
// twice, and never more than was sold minus what earlier refunds returned.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { dec } from 'src/lib/inventory';
import { RefundRestockService } from './refund-restock.service';
import { createFakeStockDb } from '../../../test/helpers/fake-stock-db';

const snapshot = (parts: Array<[string, string]>) => ({
  pinnedAt: '2026-10-08T12:00:00.000Z',
  parts: parts.map(([inventoryItemId, qtyBase]) => ({
    inventoryItemId,
    qtyBase,
    recipeId: `r-${inventoryItemId}`,
    recipeVersion: 1,
  })),
});

const order = {
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  items: [
    // 3 bottles of water, 1 pc each.
    {
      id: 'l-water',
      name: 'Water',
      quantity: 3,
      status: 'served',
      stock: snapshot([['water', '1']]),
    },
    // A gift box: 1 candle + 2 soaps per box.
    {
      id: 'l-box',
      name: 'Gift box',
      quantity: 2,
      status: 'served',
      stock: snapshot([
        ['candle', '1'],
        ['soap', '2'],
      ]),
    },
    // A dish whose only stock item is not tracked.
    {
      id: 'l-tea',
      name: 'Tea',
      quantity: 1,
      status: 'served',
      stock: snapshot([['tea', '5']]),
    },
    // No recipe at all.
    { id: 'l-fee', name: 'Corkage', quantity: 1, status: 'served' },
    {
      id: 'l-void',
      name: 'Water',
      quantity: 1,
      status: 'cancelled',
      stock: snapshot([['water', '1']]),
    },
  ],
};

const pc = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  restaurantId: 'r-1',
  name: id[0].toUpperCase() + id.slice(1),
  baseUnit: 'pc',
  displayUnit: 'piece',
  stockBase: '10',
  ...over,
});

/** A ledger row of the order, valued at its stored unit cost. */
const row = (
  kind: string,
  orderLineId: string,
  inventoryItemId: string,
  qtyBase: string,
  unitCostBase: string,
) => ({
  restaurantId: 'r-1',
  inventoryItemId,
  kind,
  qtyBase,
  unitCostBase,
  value: dec(qtyBase).mul(dec(unitCostBase)).toFixed(2),
  orderId: 'o-1',
  orderLineId,
  performedAt: new Date('2026-10-08T12:00:00Z'),
});
/** The sale rows the order took, at the average of the day it sold. */
const sale = (
  orderLineId: string,
  inventoryItemId: string,
  qtyBase: string,
  unitCostBase: string,
) => row('sale', orderLineId, inventoryItemId, qtyBase, unitCostBase);
const SALES = () => [
  sale('l-water', 'water', '-3', '20'),
  sale('l-box', 'candle', '-2', '90'),
  sale('l-box', 'soap', '-4', '35'),
];

function setup(
  opts: { features?: string[]; ledger?: Array<Record<string, any>> } = {},
) {
  const db = createFakeStockDb({
    items: [
      // Sold at ₹20; today's average is ₹25 and the last purchase ₹26.
      pc('water', {
        avgCostBase: '25',
        lastCostBase: '26',
        restockOnReturn: true,
      }),
      pc('candle', { avgCostBase: '100', restockOnReturn: true }),
      pc('soap', { avgCostBase: '40' }),
      pc('tea', { baseUnit: 'g', displayUnit: 'g', trackStock: false }),
    ],
    orders: [order],
    restaurants: [
      { id: 'r-1', enabledFeatures: opts.features ?? ['inventory'] },
      { id: 'r-2', enabledFeatures: ['inventory'] },
    ],
    users: [{ id: 'u-m', name: 'Asha' }],
    ledger: opts.ledger ?? SALES(),
  });
  const recompute = jest
    .fn()
    .mockResolvedValue([
      { menuItemId: 'm-water', optionId: '', state: 'ok', portions: 12 },
    ]);
  const events = { emit: jest.fn() };
  const service = new RefundRestockService(
    db.client,
    { recompute } as never,
    events as never,
  );
  const post = (
    requests: Array<{ orderLineId: string; qty: number }>,
    refundId = 'ref-1',
  ) =>
    service.post(db.client, 'r-1', {
      orderId: 'o-1',
      orderNumber: 'ORD-1',
      refundId,
      requests,
      performedById: 'u-m',
    });
  const postLenient = (
    requests: Array<{ orderLineId: string; qty: number }>,
    refundId = 'ref-1',
  ) =>
    service.post(db.client, 'r-1', {
      orderId: 'o-1',
      orderNumber: 'ORD-1',
      refundId,
      requests,
      performedById: 'u-m',
      lenient: true,
    });
  const skippedAudits = () =>
    (db.client.auditLog.create as jest.Mock).mock.calls
      .map(([a]) => a.data)
      .filter((d) => d.action === 'inventory.restock_skipped');
  const restocks = () => db.ledger.filter((r) => r.kind === 'return_restock');
  return {
    db,
    service,
    post,
    postLenient,
    skippedAudits,
    restocks,
    recompute,
    events,
  };
}

const rejection = async (p: Promise<unknown>) => {
  const e: any = await p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );
  return { status: e.getStatus?.(), body: e.getResponse?.() };
};

describe('RefundRestockService.post', () => {
  it("refund 2 of 3 bottles: +2 pc return_restock at the sale's ₹20, not today's ₹25", async () => {
    const t = setup();
    const changes = await t.post([{ orderLineId: 'l-water', qty: 2 }]);
    expect(t.restocks()).toEqual([
      expect.objectContaining({
        restaurantId: 'r-1',
        inventoryItemId: 'water',
        kind: 'return_restock',
        qtyBase: '2.000',
        unitCostBase: '20.000000',
        value: '40.00',
        orderId: 'o-1',
        orderLineId: 'l-water',
        sourceType: 'order_line',
        sourceId: 'ref-1',
        performedById: 'u-m',
        performedBy: 'Asha',
        idempotencyKey: 'restock:ref-1:l-water:water',
      }),
    ]);
    expect(t.db.stockOf('water')).toBe('12.000');
    // Blended in at ₹20: (10 × 25 + 2 × 20) / 12.
    expect(t.db.avgOf('water')).toBe('24.166667');
    // keepLastCost: a return is not a purchase.
    expect(t.db.lastCostOf('water')).toBe('26');
    // Availability restated for the items it moved, returned for after commit.
    expect(t.recompute).toHaveBeenCalledWith(
      t.db.client,
      'r-1',
      { inventoryItemIds: ['water'] },
      expect.any(Number),
    );
    expect(changes).toHaveLength(1);
  });

  it('a multi-part line returns every part at its own sale cost', async () => {
    const t = setup();
    await t.post([{ orderLineId: 'l-box', qty: 1 }]);
    expect(
      t
        .restocks()
        .map((r) => [
          r.inventoryItemId,
          r.qtyBase,
          r.unitCostBase,
          r.value,
          r.idempotencyKey,
        ]),
    ).toEqual([
      ['candle', '1.000', '90.000000', '90.00', 'restock:ref-1:l-box:candle'],
      ['soap', '2.000', '35.000000', '70.00', 'restock:ref-1:l-box:soap'],
    ]);
  });

  it('more than is left (counting earlier return_restock rows) → 422 RESTOCK_LINE_INVALID with maxQty', async () => {
    const t = setup();
    await t.post([{ orderLineId: 'l-water', qty: 2 }], 'ref-1');
    const e = await rejection(
      t.post([{ orderLineId: 'l-water', qty: 2 }], 'ref-2'),
    );
    expect(e).toMatchObject({
      status: 422,
      body: {
        code: 'RESTOCK_LINE_INVALID',
        details: { orderLineId: 'l-water', maxQty: 1 },
      },
    });
    expect(t.restocks()).toHaveLength(1);
    // The one left still goes back.
    await t.post([{ orderLineId: 'l-water', qty: 1 }], 'ref-2');
    expect(t.db.stockOf('water')).toBe('13.000');
  });

  it('more than the line sold → 422 with maxQty = quantity', async () => {
    const t = setup();
    const e = await rejection(t.post([{ orderLineId: 'l-water', qty: 4 }]));
    expect(e.body).toMatchObject({
      code: 'RESTOCK_LINE_INVALID',
      details: { maxQty: 3 },
    });
  });

  it.each([
    ['a line not on the order', 'l-ghost'],
    ['a line whose only item is untracked', 'l-tea'],
    ['a line with no stock parts', 'l-fee'],
    ['a cancelled line', 'l-void'],
  ])(
    '%s → 422 RESTOCK_LINE_INVALID, nothing posted',
    async (_label, orderLineId) => {
      const t = setup();
      const e = await rejection(t.post([{ orderLineId, qty: 1 }]));
      expect(e).toMatchObject({
        status: 422,
        body: { code: 'RESTOCK_LINE_INVALID' },
      });
      expect(t.restocks()).toHaveLength(0);
    },
  );

  it('a line named twice → 422 and nothing posted, even though each alone fits', async () => {
    const t = setup();
    const e = await rejection(
      t.post([
        { orderLineId: 'l-water', qty: 1 },
        { orderLineId: 'l-water', qty: 1 },
      ]),
    );
    expect(e.body).toMatchObject({ code: 'RESTOCK_LINE_INVALID' });
    expect(t.restocks()).toHaveLength(0);
    expect(t.db.stockOf('water')).toBe('10.000');
  });

  it('inventory feature off → 403 FEATURE_DISABLED', async () => {
    const t = setup({ features: [] });
    const e = await rejection(t.post([{ orderLineId: 'l-water', qty: 1 }]));
    expect(e).toMatchObject({
      status: 403,
      body: { code: 'FEATURE_DISABLED' },
    });
    expect(t.restocks()).toHaveLength(0);
  });

  it('no requests: nothing is read or written', async () => {
    const t = setup({ features: [] });
    await expect(t.post([])).resolves.toEqual([]);
    expect(t.restocks()).toHaveLength(0);
  });

  it("another business's order id finds no lines (tenant scoped)", async () => {
    const t = setup();
    const e = await rejection(
      t.service.post(t.db.client, 'r-2', {
        orderId: 'o-1',
        refundId: 'ref-x',
        requests: [{ orderLineId: 'l-water', qty: 1 }],
        performedById: 'u-m',
      }),
    );
    expect(e).toMatchObject({
      status: 422,
      body: { code: 'RESTOCK_LINE_INVALID', details: { maxQty: 0 } },
    });
    expect(t.restocks()).toHaveLength(0);
  });
});

describe('RefundRestockService.restockable', () => {
  it('lists lines with tracked stock parts, what was returned, what is left and the default', async () => {
    const t = setup();
    await t.post([{ orderLineId: 'l-water', qty: 1 }]);
    const { lines } = await t.service.restockable('r-1', 'o-1');
    expect(lines.map((l) => l.orderLineId)).toEqual(['l-water', 'l-box']);
    expect(lines[0]).toMatchObject({
      name: 'Water',
      quantity: 3,
      restockedQty: 1,
      maxQty: 2,
      // Every part item has restockOnReturn.
      defaultOn: true,
      parts: [
        {
          inventoryItemId: 'water',
          name: 'Water',
          baseUnit: 'pc',
          displayUnit: 'piece',
          qtyBase: '1.000',
        },
      ],
    });
    // Soap is not restockOnReturn: the box is off by default.
    expect(lines[1]).toMatchObject({
      quantity: 2,
      restockedQty: 0,
      maxQty: 2,
      defaultOn: false,
    });
    expect(lines[1].parts.map((p) => p.inventoryItemId)).toEqual([
      'candle',
      'soap',
    ]);
  });

  it("an unknown or other business's order has nothing to restock", async () => {
    const t = setup();
    await expect(t.service.restockable('r-1', 'o-9')).resolves.toEqual({
      lines: [],
    });
    await expect(t.service.restockable('r-2', 'o-1')).resolves.toEqual({
      lines: [],
    });
  });
});

describe('what can go back is what the line still has consumed', () => {
  it('a line with a snapshot but no sale rows → 422, maxQty 0', async () => {
    const t = setup({ ledger: [] });
    const e = await rejection(t.post([{ orderLineId: 'l-water', qty: 1 }]));
    expect(e).toMatchObject({
      status: 422,
      body: { code: 'RESTOCK_LINE_INVALID', details: { maxQty: 0 } },
    });
    expect(t.restocks()).toHaveLength(0);
  });

  it('a line reversed before the refund (sold 3, returned 3) → 422, maxQty 0', async () => {
    const t = setup({
      ledger: [
        sale('l-water', 'water', '-3', '20'),
        row('sale_reversal', 'l-water', 'water', '3', '20'),
      ],
    });
    const e = await rejection(t.post([{ orderLineId: 'l-water', qty: 1 }]));
    expect(e.body).toMatchObject({ details: { maxQty: 0 } });
    expect(t.db.stockOf('water')).toBe('10.000');
  });

  it('partly reversed (3 → 2): only 2 can go back', async () => {
    const t = setup({
      ledger: [
        sale('l-water', 'water', '-3', '20'),
        row('sale_reversal', 'l-water', 'water', '1', '20'),
      ],
    });
    const e = await rejection(t.post([{ orderLineId: 'l-water', qty: 3 }]));
    expect(e.body).toMatchObject({ details: { maxQty: 2 } });
    const { lines } = await t.service.restockable('r-1', 'o-1');
    expect(lines.find((l) => l.orderLineId === 'l-water')).toMatchObject({
      quantity: 3,
      maxQty: 2,
    });
  });

  it('a multi-part line is limited by its scarcest part', async () => {
    // Soap: one box's worth (2) already came back by reversal.
    const t = setup({
      ledger: [...SALES(), row('sale_reversal', 'l-box', 'soap', '2', '35')],
    });
    const e = await rejection(t.post([{ orderLineId: 'l-box', qty: 2 }]));
    expect(e.body).toMatchObject({ details: { maxQty: 1 } });
  });

  it('the cost is the stored unit cost of the sale rows, not value ÷ qty', async () => {
    // 3 pc at ₹0.123457 is valued −₹0.37; 0.37 / 3 would be 0.123333.
    const t = setup({ ledger: [sale('l-water', 'water', '-3', '0.123457')] });
    await t.post([{ orderLineId: 'l-water', qty: 1 }]);
    expect(t.restocks()[0]).toMatchObject({ unitCostBase: '0.123457' });
  });

  it('plan() returns the planned lines, nothing skipped, and the sale cost; it writes nothing', async () => {
    const t = setup();
    const out = await t.service.plan(t.db.client, 'r-1', 'o-1', [
      { orderLineId: 'l-water', qty: 2 },
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.planned).toHaveLength(1);
    expect(out.planned[0]).toMatchObject({ qty: 2 });
    expect(out.costOf('l-water', 'water')?.toFixed(6)).toBe('20.000000');
    expect(out.costOf('l-water', 'candle')).toBeNull();
    expect(t.restocks()).toHaveLength(0);
  });
});

describe('lenient post (a gateway refund completing)', () => {
  it('never throws: bad lines skipped, quantities clamped, the rest posted, the skip audited', async () => {
    const t = setup();
    await t.post([{ orderLineId: 'l-water', qty: 2 }], 'ref-0');
    await expect(
      t.postLenient([
        // Only 1 left after ref-0.
        { orderLineId: 'l-water', qty: 3 },
        { orderLineId: 'l-ghost', qty: 1 },
        { orderLineId: 'l-tea', qty: 1 },
        { orderLineId: 'l-box', qty: 1 },
      ]),
    ).resolves.toBeDefined();

    const mine = t.restocks().filter((r) => r.sourceId === 'ref-1');
    expect(mine.map((r) => [r.inventoryItemId, r.qtyBase]).sort()).toEqual([
      ['candle', '1.000'],
      ['soap', '2.000'],
      ['water', '1.000'],
    ]);
    expect(t.db.stockOf('water')).toBe('13.000');
    const audits = t.skippedAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      restaurantId: 'r-1',
      userId: 'u-m',
      resource: 'refund',
      resourceId: 'ref-1',
      details: {
        orderId: 'o-1',
        skipped: [
          { orderLineId: 'l-water', asked: 3, posted: 1, why: 'over_max' },
          { orderLineId: 'l-ghost', asked: 1, posted: 0, why: 'not_on_order' },
          { orderLineId: 'l-tea', asked: 1, posted: 0, why: 'no_stock_item' },
        ],
      },
    });
  });

  it('feature off: skips everything, audits it, posts nothing, never throws', async () => {
    const t = setup({ features: [] });
    await expect(
      t.postLenient([{ orderLineId: 'l-water', qty: 1 }]),
    ).resolves.toEqual([]);
    expect(t.restocks()).toHaveLength(0);
    expect(t.skippedAudits()[0]).toMatchObject({
      details: {
        skipped: [
          { orderLineId: 'l-water', asked: 1, posted: 0, why: 'feature_off' },
        ],
      },
    });
  });

  it('a line cancelled and reversed since the reservation: skipped, nothing posted', async () => {
    const t = setup({
      ledger: [
        sale('l-water', 'water', '-3', '20'),
        row('sale_reversal', 'l-water', 'water', '3', '20'),
      ],
    });
    await t.postLenient([{ orderLineId: 'l-water', qty: 2 }]);
    expect(t.restocks()).toHaveLength(0);
    expect(t.skippedAudits()[0].details.skipped).toEqual([
      { orderLineId: 'l-water', asked: 2, posted: 0, why: 'over_max' },
    ]);
  });

  it('a clean request writes no skip audit', async () => {
    const t = setup();
    await t.postLenient([{ orderLineId: 'l-water', qty: 1 }]);
    expect(t.skippedAudits()).toHaveLength(0);
    expect(t.restocks()).toHaveLength(1);
  });
});
