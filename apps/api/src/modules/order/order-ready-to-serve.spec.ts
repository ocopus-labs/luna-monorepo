// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// Ready to serve (no kitchen) through the real order paths: OrderService on
// the in-memory money db with the real stock consumption, so a bottled drink
// is proven priced, billed and deducted while it skips the KOT, the KDS and
// every station screen, and never holds the order's status.
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: jest.requireActual('src/lib/events/order.events')
    .OrderStatusChangedEvent,
}));

import { Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import { OrderConsumptionService } from 'src/modules/inventory/order-consumption.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';

const MANAGER = { role: 'manager' };

// c-1 Mains needs the kitchen; c-2 Packaged is ready to serve; c-3 Tea is
// made at its own counter (a station), so it needs prep.
const menu = {
  items: [
    {
      id: 'm-tikka',
      name: 'Paneer Tikka',
      price: 299,
      isAvailable: true,
      categoryId: 'c-1',
    },
    {
      id: 'm-pizza',
      name: 'Margherita',
      price: 400,
      isAvailable: true,
      categoryId: 'c-1',
    },
    // Inherits "ready to serve" from Packaged.
    {
      id: 'm-coke',
      name: 'Coke can',
      price: 40,
      isAvailable: true,
      categoryId: 'c-2',
    },
    // Item override in a ready-to-serve category: needs prep.
    {
      id: 'm-lassi',
      name: 'Lassi',
      price: 80,
      isAvailable: true,
      categoryId: 'c-2',
      requiresKitchen: true,
    },
    // Item override in a kitchen category: ready to serve.
    {
      id: 'm-water',
      name: 'Water bottle',
      price: 20,
      isAvailable: true,
      categoryId: 'c-1',
      requiresKitchen: false,
    },
    {
      id: 'm-chai',
      name: 'Masala chai',
      price: 30,
      isAvailable: true,
      categoryId: 'c-3',
    },
  ],
  categories: [
    { id: 'c-1', name: 'Mains', requiresKitchen: true },
    { id: 'c-2', name: 'Packaged', requiresKitchen: false },
    { id: 'c-3', name: 'Tea', requiresKitchen: true },
  ],
  modifierGroups: [],
};

import type { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const recipesSeed = (): FakeRecipe[] => [
  {
    id: 'r-tikka',
    businessId: 'r-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-tikka',
    optionId: null,
    mode: 'base',
    version: 1,
    lines: [{ inventoryItemId: 'paneer', qtyBase: '120' }],
  },
  {
    id: 'r-pizza',
    businessId: 'r-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-pizza',
    optionId: null,
    mode: 'base',
    version: 4,
    lines: [
      { inventoryItemId: 'dough', qtyBase: '250' },
      { inventoryItemId: 'mozzarella', qtyBase: '80' },
    ],
  },
  {
    id: 'r-coke',
    businessId: 'r-1',
    ownerType: 'catalog_item',
    menuItemId: 'm-coke',
    optionId: null,
    mode: 'base',
    lines: [{ inventoryItemId: 'cans', qtyBase: '1' }],
  },
  {
    id: 'r-large',
    businessId: 'r-1',
    ownerType: 'catalog_option',
    menuItemId: 'm-pizza',
    optionId: 'sz-large',
    mode: 'scale',
    scaleFactor: '1.5',
    lines: [],
  },
  {
    id: 'r-xc',
    businessId: 'r-1',
    ownerType: 'catalog_option',
    menuItemId: 'm-pizza',
    optionId: 'ao-xcheese',
    mode: 'add',
    lines: [{ inventoryItemId: 'mozzarella', qtyBase: '20' }],
  },
];

function setup(
  opts: {
    features?: string[];
    inventorySettings?: Record<string, unknown>;
    stock?: Record<string, string>;
    paneerAvg?: string;
  } = {},
) {
  const features = opts.features ?? ['inventory'];
  const settings = { taxRate: '0', inventory: opts.inventorySettings ?? {} };
  const db = createFakeMoneyDb({
    orders: [],
    payments: [],
    tables: [],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings, enabledFeatures: features },
    ],
  });
  const stock = createFakeStockDb({
    items: [
      {
        id: 'paneer',
        businessId: 'r-1',
        stockBase: opts.stock?.paneer ?? '5000',
        avgCostBase: opts.paneerAvg ?? '0.38',
        parBase: '500',
      },
      {
        id: 'dough',
        businessId: 'r-1',
        stockBase: opts.stock?.dough ?? '10000',
      },
      {
        id: 'mozzarella',
        businessId: 'r-1',
        stockBase: opts.stock?.mozzarella ?? '4000',
      },
      {
        id: 'cans',
        businessId: 'r-1',
        stockBase: '24',
        baseUnit: 'pc',
        displayUnit: 'piece',
      },
    ],
    recipes: recipesSeed(),
    restaurants: [{ id: 'r-1', enabledFeatures: features, settings }],
    menus: [{ businessId: 'r-1', categories: menu }],
  });
  // One client: orders/payments from the money db, stock tables from the stock db.
  const c = db.client as any;
  for (const k of [
    'inventoryItem',
    'stockTransaction',
    'recipe',
    'recipeLine',
    'catalogStockState',
    'menuItem',
  ]) {
    c[k] = stock.client[k];
  }
  c.$queryRaw = stock.client.$queryRaw;
  c.$executeRaw = stock.client.$executeRaw;
  c.order.create = ({ data }: any) => {
    const row = {
      id: `o-${db.orders.length + 1}`,
      createdAt: new Date(),
      deletedAt: null,
      timestamps: {},
      ...JSON.parse(JSON.stringify(data)),
    };
    db.orders.push(row);
    return Promise.resolve(row);
  };
  c.order.findUnique = ({ where }: any) => {
    const k = where.businessId_idempotencyKey;
    return Promise.resolve(
      db.orders.find(
        (o) =>
          o.businessId === k.businessId &&
          o.idempotencyKey === k.idempotencyKey,
      ) ?? null,
    );
  };
  c.customer = { findFirst: jest.fn().mockResolvedValue(null) };
  c.orderItem = { createMany: jest.fn() };
  c.outboxEvent = { create: jest.fn() };
  c.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  c.auditLog = c.auditLog ?? { create: jest.fn() };

  const availability = new StockAvailabilityService(c);
  const consumption = new OrderConsumptionService(availability);
  const events = { emit: jest.fn() };
  const service = orderServiceWithPacks(
    c,
    {
      emitOrderUpdated: jest.fn(),
      emitItemStatusChanged: jest.fn(),
      emitOrderCreated: jest.fn(),
    } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    { seatReservationForTable: jest.fn() } as never,
    { awardPointsForOrder: jest.fn() } as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    consumption,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn().mockResolvedValue(menu),
    } as never,
    events as never,
    {} as never,
  );
  const create = (items: unknown[], extra: Record<string, unknown> = {}) =>
    service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      { orderType: 'takeaway', items, ...extra } as never,
      { actorRole: 'staff' },
    );
  const line = (
    menuItemId: string,
    quantity = 1,
    extra: Record<string, unknown> = {},
  ) => {
    const mi = menu.items.find((i) => i.id === menuItemId)!;
    return {
      menuItemId,
      name: mi.name,
      quantity,
      basePrice: mi.price,
      ...extra,
    };
  };
  const linesOf = (orderId: string) =>
    db.orders.find((o) => o.id === orderId)!.items as any[];
  const restate = () => availability.recompute(c, 'r-1', { all: true }, 5);
  return {
    db,
    stock,
    service,
    create,
    line,
    linesOf,
    events,
    availability,
    restate,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

/** A station on the fake db, for the station-filtered KDS feed. */
function withStation(
  t: ReturnType<typeof setup>,
  station: { id: string; name: string; categoryIds: string[] },
) {
  (t.db.client as any).kitchenStation = {
    findFirst: ({ where }: any) =>
      Promise.resolve(
        where.id === station.id && where.businessId === 'r-1'
          ? {
              ...station,
              businessId: 'r-1',
              isActive: true,
              displayColor: '#000000',
            }
          : null,
      ),
  };
}

const orderOf = (t: ReturnType<typeof setup>, id: string) =>
  t.db.orders.find((o) => o.id === id)!;

/** The `order.status_changed` events emitted, as [previous, new] pairs. */
const statusEvents = (t: ReturnType<typeof setup>) =>
  t.events.emit.mock.calls
    .filter(([name]) => name === 'order.status_changed')
    .map(([, e]) => {
      const ev = e as OrderStatusChangedEvent;
      return [ev.previousStatus, ev.newStatus];
    });

describe('flag resolution (category, item override, inherit)', () => {
  it('resolves the item override first, then the category, else needs prep', () => {
    const of = (id: string) =>
      OrderService.readyToServeOf(
        menu as never,
        menu.items.find((i) => i.id === id)!,
      );
    expect(of('m-coke')).toBe(true); // inherits Packaged
    expect(of('m-lassi')).toBe(false); // override: needs prep
    expect(of('m-water')).toBe(true); // override: ready to serve
    expect(of('m-tikka')).toBe(false); // inherits Mains
    expect(of('m-chai')).toBe(false);
    // An unknown category, or none: needs prep.
    expect(
      OrderService.readyToServeOf(menu as never, { categoryId: 'gone' }),
    ).toBe(false);
    expect(OrderService.readyToServeOf(menu as never, {})).toBe(false);
  });
});

describe('POS create', () => {
  it('snapshots the flag on each line: ready lines start ready, prep lines pending', async () => {
    const t = setup();
    const { order } = await t.create([
      t.line('m-tikka'),
      t.line('m-coke'),
      t.line('m-water'),
      t.line('m-lassi'),
    ]);
    const lines = t.linesOf(order.id);
    expect(
      lines.map((l) => [l.menuItemId, l.status, l.readyToServe ?? false]),
    ).toEqual([
      ['m-tikka', 'pending', false],
      ['m-coke', 'ready', true],
      ['m-water', 'ready', true],
      ['m-lassi', 'pending', false],
    ]);
    // Mixed: the order waits on its kitchen lines only.
    expect(orderOf(t, order.id).status).toBe('active');
  });

  it('an order of only ready-to-serve lines is ready as it is placed', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-coke', 2), t.line('m-water')]);
    const row = orderOf(t, order.id);
    expect(row.status).toBe('ready');
    expect(row.timestamps.readyAt).toEqual(expect.any(String));
    expect(row.auditTrail.map((e: any) => e.action)).toContain(
      'order.auto_status_ready',
    );
  });

  it('a later menu edit does not change the open order', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-coke'), t.line('m-tikka')]);
    // The category stops being ready to serve after the order was placed.
    menu.categories[1]!.requiresKitchen = true;
    try {
      const kds = await t.service.getActiveOrders('r-1', undefined, {
        excludePendingApproval: true,
      });
      const items = (kds.orders[0] as any).items as any[];
      expect(items.map((i) => i.menuItemId)).toEqual(['m-tikka']);
      expect(t.linesOf(order.id)[0]).toMatchObject({
        status: 'ready',
        readyToServe: true,
      });
    } finally {
      menu.categories[1]!.requiresKitchen = false;
    }
  });

  it('still prices, bills and deducts stock for ready-to-serve lines', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-coke', 3), t.line('m-tikka')]);
    const row = orderOf(t, order.id);
    expect(row.pricing.subtotal).toBe(3 * 40 + 299);
    expect(row.pricing.total).toBe(3 * 40 + 299);
    expect(Number(row.balanceDue)).toBe(3 * 40 + 299);
    expect(t.stock.stockOf('cans')).toBe('21.000');
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
  });
});

describe('derived status', () => {
  it('a mixed order goes to preparing only when the kitchen starts its own line', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka'), t.line('m-coke')]);
    const [tikka, coke] = t.linesOf(order.id);
    expect(orderOf(t, order.id).status).toBe('active');
    // Serving the cola first changes nothing for the kitchen.
    await t.service.updateItemStatus('r-1', order.id, 'u-1', coke.id, 'served');
    expect(orderOf(t, order.id).status).toBe('active');
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      tikka.id,
      'preparing',
    );
    expect(orderOf(t, order.id).status).toBe('preparing');
    await t.service.updateItemStatus('r-1', order.id, 'u-1', tikka.id, 'ready');
    expect(orderOf(t, order.id).status).toBe('ready');
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      tikka.id,
      'served',
    );
    expect(orderOf(t, order.id).status).toBe('serving');
  });

  it('a ready-to-serve line can only be marked served', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka'), t.line('m-coke')]);
    const coke = t.linesOf(order.id)[1];
    await expect(
      t.service.updateItemStatus('r-1', order.id, 'u-1', coke.id, 'preparing'),
    ).rejects.toThrow(/only be marked served/);
    const bulk = await t.service.bulkUpdateItemStatuses(
      'r-1',
      order.id,
      'u-1',
      t.linesOf(order.id).map((l) => l.id),
      'preparing',
    );
    expect(bulk.skippedItemIds).toEqual([coke.id]);
    expect(t.linesOf(order.id)[1].status).toBe('ready');
    await t.service.updateItemStatus('r-1', order.id, 'u-1', coke.id, 'served');
    expect(t.linesOf(order.id)[1].status).toBe('served');
  });
});

describe('add items', () => {
  it('stamps new lines: a ready-to-serve line starts ready and the order stays active', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka')]);
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-coke'), t.line('m-lassi')],
    } as never);
    const lines = t.linesOf(order.id);
    expect(
      lines.slice(1).map((l) => [l.status, l.readyToServe ?? false]),
    ).toEqual([
      ['ready', true],
      ['pending', false],
    ]);
    expect(orderOf(t, order.id).status).toBe('active');
    expect(t.stock.stockOf('cans')).toBe('23.000');
  });

  it('water first, food later: a kitchen line sends a ready order back to active', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-water')]);
    expect(orderOf(t, order.id).status).toBe('ready');
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-tikka')],
    } as never);
    const row = orderOf(t, order.id);
    expect(row.status).toBe('active');
    expect(row.auditTrail.map((e: any) => e.action)).toContain(
      'order.auto_status_active',
    );
    // Back in the kitchen: the stale ready time goes.
    expect(row.timestamps.readyAt).toBeUndefined();
    expect(statusEvents(t)).toEqual([['ready', 'active']]);
  });

  it('only an order the waiter holds moves: active and preparing keep their status', () => {
    const derive = (items: any[], current: string) =>
      // The real derivation, through the service.
      (OrderService.prototype as any).deriveOrderStatus.call(
        {},
        items,
        current,
      );
    const kitchen = { status: 'pending' } as never;
    const rts = { status: 'ready', readyToServe: true } as never;
    const started = { status: 'ready' } as never;
    expect(
      OrderService.statusAfterAddingItems(
        { status: 'active', timestamps: {} },
        [kitchen],
        [kitchen],
        derive,
      ),
    ).toBeNull();
    expect(
      OrderService.statusAfterAddingItems(
        { status: 'preparing', timestamps: {} },
        [kitchen],
        [started, kitchen],
        derive,
      ),
    ).toBeNull();
    // A merge of fresh kitchen lines into a ready order whose own kitchen
    // line is done: the kitchen has started, so `preparing`.
    expect(
      OrderService.statusAfterAddingItems(
        { status: 'ready', timestamps: { placedAt: 'x', readyAt: 'y' } },
        [kitchen],
        [started, rts, kitchen],
        derive,
      ),
    ).toEqual({ status: 'preparing', timestamps: { placedAt: 'x' } });
  });

  it('served water plus another cola stays with the waiter (ready)', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-water')]);
    const water = t.linesOf(order.id)[0];
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      water.id,
      'served',
    );
    expect(orderOf(t, order.id).status).toBe('serving');
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-coke')],
    } as never);
    expect(orderOf(t, order.id).status).toBe('ready');
  });

  it('takes a round while the kitchen is cooking (QA P1-10): one bill, still preparing', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka'), t.line('m-coke')]);
    const tikka = t.linesOf(order.id)[0];
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      tikka.id,
      'preparing',
    );
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-tikka'), t.line('m-coke')],
    } as never);
    expect(orderOf(t, order.id).status).toBe('preparing');
    // The new kitchen line waits for the kitchen; the can is ready at once.
    expect(t.linesOf(order.id).map((l) => l.status)).toEqual([
      'preparing',
      'ready',
      'pending',
      'ready',
    ]);
  });

  it('a kitchen line on a served order sends it back to the kitchen (QA P1-10)', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka')]);
    const tikka = t.linesOf(order.id)[0];
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      tikka.id,
      'served',
    );
    expect(orderOf(t, order.id).status).toBe('serving');
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-tikka')],
    } as never);
    expect(orderOf(t, order.id).status).toBe('preparing');
    expect(t.linesOf(order.id).map((l) => l.status)).toEqual([
      'served',
      'pending',
    ]);
  });
});

describe('KOT and kitchen screens', () => {
  it('the KOT and its reprint carry kitchen lines only', async () => {
    const t = setup();
    const { order } = await t.create([
      t.line('m-tikka'),
      t.line('m-coke'),
      t.line('m-water'),
    ]);
    const first = await t.service.printKot('r-1', order.id, 'u-1');
    expect(first.kot.items.map((i) => i.menuItemId)).toEqual(['m-tikka']);
    const again = await t.service.reprintKot('r-1', order.id, 'u-1');
    expect(again.kot.isReprint).toBe(true);
    expect(again.kot.items.map((i) => i.menuItemId)).toEqual(['m-tikka']);
  });

  it('an order of only ready-to-serve lines has no KOT, and logs none', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-coke'), t.line('m-water')]);
    await expect(t.service.printKot('r-1', order.id, 'u-1')).rejects.toThrow(
      'Nothing on this order goes to the kitchen.',
    );
    await expect(t.service.reprintKot('r-1', order.id, 'u-1')).rejects.toThrow(
      'Nothing on this order goes to the kitchen.',
    );
    expect(
      orderOf(t, order.id).auditTrail.map((e: any) => e.action),
    ).not.toContain('order.kot_printed');
  });

  it('the KDS feed drops ready-to-serve lines, and orders with nothing else', async () => {
    const t = setup();
    const mixed = await t.create([t.line('m-tikka'), t.line('m-coke')]);
    await t.create([t.line('m-coke'), t.line('m-water')]);
    const kds = await t.service.getActiveOrders('r-1', undefined, {
      excludePendingApproval: true,
    });
    expect(kds.orders.map((o: any) => o.id)).toEqual([mixed.order.id]);
    expect(
      ((kds.orders[0] as any).items as any[]).map((i) => i.menuItemId),
    ).toEqual(['m-tikka']);
    // The POS open-orders view still has every line of every order.
    const pos = await t.service.getActiveOrders('r-1');
    expect(pos.orders).toHaveLength(2);
    const posMixed = pos.orders.find(
      (o: any) => o.id === mixed.order.id,
    ) as any;
    expect(posMixed.items).toHaveLength(2);
  });

  it('a station never sees ready-to-serve lines, even from a category routed to it', async () => {
    const t = setup();
    withStation(t, {
      id: 's-tea',
      name: 'Tea counter',
      categoryIds: ['c-2', 'c-3'],
    });
    const { order } = await t.create([
      t.line('m-chai'),
      t.line('m-coke'),
      t.line('m-tikka'),
    ]);
    const feed = await t.service.getActiveOrders('r-1', 's-tea');
    expect(feed.orders).toHaveLength(1);
    const o = feed.orders[0] as any;
    expect(o.id).toBe(order.id);
    expect(o.items.map((i: any) => i.menuItemId)).toEqual(['m-chai']);
    // The tikka is the main kitchen's; the cola is nobody's.
    expect(o._stationMeta.otherPendingItems).toBe(1);
    // An order of only a routed ready-to-serve line reaches no station.
    await t.create([t.line('m-coke')]);
    const again = await t.service.getActiveOrders('r-1', 's-tea');
    expect(again.orders).toHaveLength(1);
  });
});

describe('QR accept', () => {
  const qrOrder = (items: any[]) => ({
    id: 'o-qr',
    businessId: 'r-1',
    orderNumber: 'ORD-QR',
    orderSource: 'customer_qr',
    orderType: 'takeaway',
    status: 'pending_approval',
    paymentStatus: 'pending',
    items,
    pricing: {
      subtotal: 100,
      total: 100,
      taxAmount: 0,
      taxRate: 0,
      discountAmount: 0,
    },
    timestamps: {},
    auditTrail: [],
    deletedAt: null,
  });
  const cola = {
    id: 'q-cola',
    menuItemId: 'm-coke',
    name: 'Coke can',
    quantity: 1,
    basePrice: 40,
    totalPrice: 40,
    status: 'pending',
    readyToServe: true,
    categoryId: 'c-2',
  };
  const tikka = {
    id: 'q-tikka',
    menuItemId: 'm-tikka',
    name: 'Paneer Tikka',
    quantity: 1,
    basePrice: 299,
    totalPrice: 299,
    status: 'pending',
    categoryId: 'c-1',
  };

  it('ready lines wait with the order and become ready when staff accept', async () => {
    const t = setup();
    t.db.orders.push(qrOrder([{ ...tikka }, { ...cola }]));
    expect(t.linesOf('o-qr').map((l) => l.status)).toEqual([
      'pending',
      'pending',
    ]);
    await t.service.acceptQrOrder('r-1', 'o-qr', 'u-1', MANAGER);
    expect(t.linesOf('o-qr').map((l) => l.status)).toEqual([
      'pending',
      'ready',
    ]);
    expect(orderOf(t, 'o-qr').status).toBe('active');
    // Accepting takes the stock of every line, the cola's included.
    expect(t.stock.stockOf('cans')).toBe('23.000');
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
  });

  it('an accepted QR order of only ready-to-serve lines is ready at once', async () => {
    const t = setup();
    t.db.orders.push(qrOrder([{ ...cola }]));
    await t.service.acceptQrOrder('r-1', 'o-qr', 'u-1', MANAGER);
    const row = orderOf(t, 'o-qr');
    expect(row.status).toBe('ready');
    expect(row.timestamps.confirmedAt).toEqual(expect.any(String));
    expect(row.timestamps.readyAt).toEqual(expect.any(String));
    // The event says what was written, not the requested `active`.
    expect(statusEvents(t)).toEqual([['pending_approval', 'ready']]);
  });

  it('a mixed QR order is accepted as active', async () => {
    const t = setup();
    t.db.orders.push(qrOrder([{ ...tikka }, { ...cola }]));
    await t.service.acceptQrOrder('r-1', 'o-qr', 'u-1', MANAGER);
    expect(statusEvents(t)).toEqual([['pending_approval', 'active']]);
  });
});
