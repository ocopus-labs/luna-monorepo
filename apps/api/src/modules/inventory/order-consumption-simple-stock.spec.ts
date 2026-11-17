// Pricing v4 owner decision (PR #490): with `simple-stock` on and full
// `inventory` off, a sale takes 1 from the product's (or variant's) own
// stock per unit through the existing consumption path; a cancellation puts
// it back exactly once; recipes (multi-line, or not a piece-counted retail
// item) never consume; with `inventory` on too, recipes win and nothing is
// taken twice. Money/stock path: the ledger is asserted row by row.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { OrderConsumptionService } from './order-consumption.service';
import { StockAvailabilityService } from './stock-availability.service';
import { inventoryFlagsOf, ownStockOnly } from './inventory-flags';
import { RefundRestockService } from './refund-restock.service';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';

const MENU = {
  categories: [{ id: 'c-1', name: 'Shop' }],
  items: [
    { id: 'm-shirt', name: 'Shirt', price: 900, categoryId: 'c-1' },
    { id: 'm-mug', name: 'Mug', price: 300, categoryId: 'c-1' },
    { id: 'm-latte', name: 'Latte', price: 180, categoryId: 'c-1' },
  ],
  modifierGroups: [],
};

const RECIPES = (): FakeRecipe[] => [
  // A plain product's own stock: 1 pc of a retail item.
  {
    id: 'r-mug',
    businessId: 'b-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-mug',
    optionId: null,
    mode: 'base',
    lines: [{ inventoryItemId: 'mug', qtyBase: '1' }],
  },
  // A size variant's own stock (the generator's 1 pc `replace` recipe).
  {
    id: 'r-shirt-m',
    businessId: 'b-1',
    ownerType: 'catalog_option',
    menuItemId: 'm-shirt',
    optionId: 'v-m',
    mode: 'replace',
    lines: [{ inventoryItemId: 'shirt-m', qtyBase: '1' }],
  },
  // A real recipe: only full inventory consumes it.
  {
    id: 'r-latte',
    businessId: 'b-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-latte',
    optionId: null,
    mode: 'base',
    lines: [
      { inventoryItemId: 'milk', qtyBase: '200' },
      { inventoryItemId: 'beans', qtyBase: '18' },
    ],
  },
];

const retail = (id: string) => ({
  id,
  businessId: 'b-1',
  kind: 'retail',
  baseUnit: 'pc',
  displayUnit: 'piece',
  stockBase: '10',
  avgCostBase: '100',
  restockOnReturn: true,
});

const line = (
  id: string,
  menuItemId: string,
  quantity: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  menuItemId,
  name: menuItemId,
  quantity,
  status: 'pending',
  ...extra,
});

function setup(features: string[]) {
  const db = createFakeStockDb({
    items: [
      retail('mug'),
      retail('shirt-m'),
      { id: 'milk', businessId: 'b-1', baseUnit: 'ml', stockBase: '5000' },
      { id: 'beans', businessId: 'b-1', baseUnit: 'g', stockBase: '1000' },
    ],
    recipes: RECIPES(),
    orders: [
      {
        id: 'o-1',
        businessId: 'b-1',
        status: 'active',
        orderNumber: 'ORD-1',
        staffName: 'Asha',
        orderSource: 'pos',
        timestamps: {},
        items: [
          line('l-mug', 'm-mug', 2),
          line('l-shirt', 'm-shirt', 3, { variantId: 'v-m' }),
          line('l-latte', 'm-latte', 1),
        ],
      },
    ],
    restaurants: [{ id: 'b-1', enabledFeatures: features }],
    menus: [{ businessId: 'b-1', categories: MENU }],
  });
  const flags = inventoryFlagsOf({ enabledFeatures: features });
  const service = new OrderConsumptionService(
    new StockAvailabilityService(db.client),
  );
  const run = () =>
    service.reconcile(
      db.client,
      'b-1',
      'o-1',
      { userId: 'u-1', name: 'Asha' },
      [],
      flags,
      MENU.items as never,
    );
  const ledger = () =>
    db.ledger
      .map((r: Record<string, unknown>) => ({
        kind: r.kind as string,
        item: r.inventoryItemId as string,
        qty: new Prisma.Decimal(r.qtyBase as string).toString(),
      }))
      .sort((a, b) => `${a.item}${a.kind}`.localeCompare(`${b.item}${b.kind}`));
  const setStatus = (status: string) => {
    (db.order('o-1') as { status: string }).status = status;
  };
  return { db, run, ledger, setStatus };
}

describe('inventory flags (pricing v4)', () => {
  it('simple stock tracks and consumes own stock; inventory is full; nothing on is off', () => {
    const simple = inventoryFlagsOf({ enabledFeatures: ['simple-stock'] });
    expect(simple).toMatchObject({
      enabled: true,
      full: false,
      consumes: true,
    });
    expect(ownStockOnly(simple)).toBe(true);
    const full = inventoryFlagsOf({ enabledFeatures: ['inventory'] });
    expect(full).toMatchObject({ enabled: true, full: true, consumes: true });
    expect(ownStockOnly(full)).toBe(false);
    expect(inventoryFlagsOf({ enabledFeatures: ['pos'] })).toMatchObject({
      enabled: false,
      full: false,
      consumes: false,
    });
    // The owner's "deduct from sales" switch still applies.
    expect(
      inventoryFlagsOf({
        enabledFeatures: ['simple-stock'],
        settings: { inventory: { deductFromSales: false } },
      }).consumes,
    ).toBe(false);
  });
});

describe('OrderConsumptionService.reconcile with simple stock only', () => {
  it('takes 1 own stock per unit for a product and a variant; a recipe takes nothing', async () => {
    const s = setup(['simple-stock']);
    const r = await s.run();
    expect(r.snapshotted).toBe(3);
    expect(s.ledger()).toEqual([
      { kind: 'sale', item: 'mug', qty: '-2' },
      { kind: 'sale', item: 'shirt-m', qty: '-3' },
    ]);
    expect(s.db.stockOf('mug')).toBe('8.000');
    expect(s.db.stockOf('shirt-m')).toBe('7.000');
    expect(s.db.stockOf('milk')).toBe('5000.000');
  });

  it('a second reconcile takes nothing more (idempotent)', async () => {
    const s = setup(['simple-stock']);
    await s.run();
    await s.run();
    expect(s.db.stockOf('mug')).toBe('8.000');
    expect(s.ledger().filter((r) => r.kind === 'sale')).toHaveLength(2);
  });

  it('cancelling the order puts the stock back exactly once', async () => {
    const s = setup(['simple-stock']);
    await s.run();
    s.setStatus('cancelled');
    await s.run();
    await s.run();
    expect(s.db.stockOf('mug')).toBe('10.000');
    expect(s.db.stockOf('shirt-m')).toBe('10.000');
    expect(s.ledger().filter((r) => r.kind === 'sale_reversal')).toEqual([
      { kind: 'sale_reversal', item: 'mug', qty: '2' },
      { kind: 'sale_reversal', item: 'shirt-m', qty: '3' },
    ]);
  });

  it('nothing on: no reads, no movements', async () => {
    const s = setup([]);
    const r = await s.run();
    expect(r).toEqual({ snapshotted: 0, posted: 0, stockStates: [] });
    expect(s.ledger()).toEqual([]);
  });
});

describe('with full inventory on too: recipes win, nothing is taken twice', () => {
  it('own stock once per unit, and the latte recipe consumes', async () => {
    const s = setup(['inventory', 'simple-stock']);
    await s.run();
    expect(s.ledger()).toEqual([
      { kind: 'sale', item: 'beans', qty: '-18' },
      { kind: 'sale', item: 'milk', qty: '-200' },
      { kind: 'sale', item: 'mug', qty: '-2' },
      { kind: 'sale', item: 'shirt-m', qty: '-3' },
    ]);
    expect(s.db.stockOf('mug')).toBe('8.000');
  });
});

describe('a refund of a simple-stock sale restocks exactly once', () => {
  it('two refunds with the same id put back once; the line can never go above what sold', async () => {
    const s = setup(['simple-stock']);
    await s.run();
    const restock = new RefundRestockService(
      s.db.client,
      { recompute: jest.fn().mockResolvedValue([]) } as never,
      { emit: jest.fn() } as never,
    );
    const post = () =>
      restock.post(s.db.client, 'b-1', {
        orderId: 'o-1',
        orderNumber: 'ORD-1',
        refundId: 'ref-1',
        requests: [{ orderLineId: 'l-mug', qty: 2 }],
        performedById: 'u-1',
      });
    await post();
    await post().catch(() => undefined);
    expect(s.db.stockOf('mug')).toBe('10.000');
    expect(s.ledger().filter((r) => r.kind === 'return_restock')).toEqual([
      { kind: 'return_restock', item: 'mug', qty: '2' },
    ]);
  });
});
