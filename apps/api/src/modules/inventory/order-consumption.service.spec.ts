// CAT-6 (foundations plan §3.7 "Inventory"): stock consumption pins the
// recipes of an order's lines from the catalog items the order create
// already read (its pricing menu), so the order transaction carries no
// catalog read; without them (status changes, add items, offline replays
// from an older price book) it reads the lines' pricing menu itself, one
// scoped statement. Both give the same snapshots and the same ledger.
// The rows path of that statement is the catalog-analytics-reads e2e on
// pos_test; this fake answers it as the reader answers stale rows.
import { Prisma } from '@prisma/client';
import { inventorySettingsOf } from '@ocopus/domain';
import { isCatalogScoped } from 'src/modules/catalog';
import { OrderConsumptionService } from './order-consumption.service';
import { StockAvailabilityService } from './stock-availability.service';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';
import { isCatalogRead } from '../../../test/helpers/fake-catalog-raw';

const FLAGS = {
  enabled: true,
  full: true,
  settings: inventorySettingsOf({ inventory: { deductFromSales: true } }),
  consumes: true,
};

const MENU = {
  categories: [{ id: 'c-1', name: 'Mains' }],
  items: [
    { id: 'm-dosa', name: 'Dosa', price: 100, categoryId: 'c-1' },
    {
      id: 'm-combo',
      name: 'Breakfast combo',
      price: 180,
      categoryId: 'c-1',
      isCombo: true,
      comboComponents: [{ menuItemId: 'm-dosa', quantity: 2, name: 'Dosa' }],
    },
    { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-1' },
  ],
  modifierGroups: [],
};

const RECIPES = (): FakeRecipe[] => [
  {
    id: 'r-dosa',
    businessId: 'r-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-dosa',
    optionId: null,
    mode: 'base',
    version: 2,
    lines: [{ inventoryItemId: 'batter', qtyBase: '120' }],
  },
  {
    id: 'r-tea',
    businessId: 'r-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-tea',
    optionId: null,
    mode: 'base',
    lines: [{ inventoryItemId: 'leaf', qtyBase: '5' }],
  },
];

const line = (id: string, menuItemId: string, quantity: number) => ({
  id,
  menuItemId,
  name: menuItemId,
  quantity,
  status: 'pending',
});

function setup() {
  const db = createFakeStockDb({
    items: [
      { id: 'batter', businessId: 'r-1', baseUnit: 'g', stockBase: '5000' },
      { id: 'leaf', businessId: 'r-1', baseUnit: 'g', stockBase: '500' },
    ],
    recipes: RECIPES(),
    orders: [
      {
        id: 'o-1',
        businessId: 'r-1',
        status: 'active',
        orderNumber: 'ORD-1',
        staffName: 'Asha',
        orderSource: 'pos',
        timestamps: {},
        items: [line('l-1', 'm-combo', 1), line('l-2', 'm-tea', 3)],
      },
    ],
    restaurants: [{ id: 'r-1', enabledFeatures: ['inventory'] }],
    menus: [{ businessId: 'r-1', categories: MENU }],
  });
  const service = new OrderConsumptionService(
    new StockAvailabilityService(db.client),
  );
  const queryRaw = (db.client as { $queryRaw: jest.Mock }).$queryRaw;
  const catalogReads = () =>
    queryRaw.mock.calls.map(([q]) => q as Prisma.Sql).filter(isCatalogRead);
  const run = (known?: typeof MENU.items) =>
    service.reconcile(
      db.client,
      'r-1',
      'o-1',
      { userId: 'u-1', name: 'Asha' },
      [],
      FLAGS,
      known,
    );
  const ledger = () =>
    db.ledger
      .map((r: Record<string, unknown>) => ({
        kind: r.kind as string,
        item: r.inventoryItemId as string,
        line: r.orderLineId as string,
        qty: new Prisma.Decimal(r.qtyBase as string).toString(),
      }))
      .sort((a, b) => `${a.line}${a.item}`.localeCompare(`${b.line}${b.item}`));
  return { db, run, catalogReads, ledger };
}

const EXPECTED = [
  // The combo takes its component's recipe: 2 dosas × 120 g.
  { kind: 'sale', item: 'batter', line: 'l-1', qty: '-240' },
  { kind: 'sale', item: 'leaf', line: 'l-2', qty: '-15' },
];

describe('OrderConsumptionService.reconcile: catalog items (CAT-6)', () => {
  it('with the pricing menu already read: no catalog statement, recipes pinned, ledger posted', async () => {
    const s = setup();
    const r = await s.run(MENU.items);
    expect(s.catalogReads()).toHaveLength(0);
    expect(r.snapshotted).toBe(2);
    expect(s.ledger()).toEqual(EXPECTED);
  });

  it('without it: one scoped catalog statement for the lines, the same ledger', async () => {
    const s = setup();
    const r = await s.run();
    const reads = s.catalogReads();
    expect(reads).toHaveLength(1);
    expect(isCatalogScoped(reads[0], 'r-1')).toBe(true);
    // The lines' items (the pricing read follows their combo parts).
    expect(reads[0].values).toContainEqual(['m-combo', 'm-tea']);
    expect(r.snapshotted).toBe(2);
    expect(s.ledger()).toEqual(EXPECTED);
  });

  it('known items that miss a line are not trusted: it reads the lines instead', async () => {
    const s = setup();
    await s.run(MENU.items.filter((i) => i.id !== 'm-tea'));
    expect(s.catalogReads()).toHaveLength(1);
    expect(s.ledger()).toEqual(EXPECTED);
  });

  it('known items without a combo part the walk reaches are not trusted either', async () => {
    const s = setup();
    // The lines are there, the combo's component (m-dosa) is not: a set
    // read shallower than the walk.
    await s.run(MENU.items.filter((i) => i.id !== 'm-dosa'));
    expect(s.catalogReads()).toHaveLength(1);
    expect(s.ledger()).toEqual(EXPECTED);
  });

  it('a second reconcile pins nothing and reads nothing (snapshots are kept)', async () => {
    const s = setup();
    await s.run(MENU.items);
    const again = await s.run();
    expect(again.snapshotted).toBe(0);
    expect(s.catalogReads()).toHaveLength(0);
    expect(s.ledger()).toEqual(EXPECTED);
  });
});
