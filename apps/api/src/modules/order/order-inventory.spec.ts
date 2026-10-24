// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// The deduction lifecycle through the real order paths (inventory-brief §8,
// BE-INV-07, BE-INV-08, BE-INV-32): OrderService on the in-memory money db,
// with the real OrderConsumptionService and StockAvailabilityService on an
// in-memory stock ledger. Asserted on the resulting stock, to the gram.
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
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { ConflictException, Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import { OrderConsumptionService } from 'src/modules/inventory/order-consumption.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { postMovements } from 'src/modules/inventory/stock-ledger';
import { dec } from 'src/lib/inventory';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import {
  createFakeStockDb,
  type FakeRecipe,
} from '../../../test/helpers/fake-stock-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MANAGER = { role: 'manager' };

const menu = {
  items: [
    {
      id: 'm-tikka',
      name: 'Paneer Tikka',
      price: 299,
      isAvailable: true,
      categoryId: 'c-1',
      requiresKitchen: true,
    },
    {
      id: 'm-pizza',
      name: 'Margherita',
      price: 400,
      isAvailable: true,
      categoryId: 'c-1',
      requiresKitchen: true,
      modifiers: {
        sizes: [{ id: 'sz-large', name: 'Large', price: 100 }],
        addOns: [{ id: 'ao-xcheese', name: 'Extra cheese', price: 40 }],
      },
    },
    {
      id: 'm-water',
      name: 'Water',
      price: 20,
      isAvailable: true,
      categoryId: 'c-1',
    },
    {
      id: 'm-coke',
      name: 'Coke can',
      price: 40,
      isAvailable: true,
      categoryId: 'c-2',
    },
    {
      id: 'm-off',
      name: 'Sold out',
      price: 50,
      isAvailable: false,
      categoryId: 'c-1',
    },
  ],
  categories: [
    { id: 'c-1', name: 'Mains', requiresKitchen: true },
    { id: 'c-2', name: 'Drinks', requiresKitchen: false },
  ],
  modifierGroups: [],
};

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

describe('order ↔ stock lifecycle (§8)', () => {
  it('POS create takes the recipe of every line, in the order transaction', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2)]);
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    const rows = t.stock.ledger.filter((r) => r.orderId === order.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'sale',
      qtyBase: '-240.000',
      orderLineId: t.linesOf(order.id)[0].id,
      recipeId: 'r-tikka',
      recipeVersion: 1,
      sourceType: 'order_line',
      // Valued at the average at the moment: 240 g × ₹0.38.
      value: '-91.20',
    });
    // The line carries its pinned snapshot.
    expect(t.linesOf(order.id)[0].stock.parts).toEqual([
      {
        inventoryItemId: 'paneer',
        qtyBase: '120',
        recipeId: 'r-tikka',
        recipeVersion: 1,
      },
    ]);
  });

  it('Large Margherita with Extra cheese ×2 moves dough and mozzarella by the right grams', async () => {
    const t = setup();
    await t.create([
      t.line('m-pizza', 2, {
        modifiers: {
          size: { id: 'sz-large', price: 100 },
          addOns: [{ id: 'ao-xcheese', price: 40 }],
        },
      }),
    ]);
    expect(t.stock.stockOf('dough')).toBe('9250.000'); // −2 × 1.5 × 250
    expect(t.stock.stockOf('mozzarella')).toBe('3720.000'); // −2 × (1.5 × 80 + 20)
  });

  it('adding items takes only the new lines', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka')]);
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-tikka', 3)],
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('4520.000');
    expect(t.stock.ledger.filter((r) => r.kind === 'sale')).toHaveLength(2);
  });

  it('a quantity change posts the difference', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    const id = t.linesOf(order.id)[0].id;
    await t.service.updateItemQuantity('r-1', order.id, 'u-1', {
      itemId: id,
      quantity: 5,
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('4400.000');
    await t.service.updateItemQuantity('r-1', order.id, 'u-1', {
      itemId: id,
      quantity: 1,
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
  });

  it('cancelling a pending line puts its stock back', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    const id = t.linesOf(order.id)[0].id;
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      id,
      { reason: 'customer_changed_mind' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('5000.000');
    expect(t.stock.ledger.map((r) => r.kind)).toEqual([
      'sale',
      'sale_reversal',
    ]);
  });

  it('cancelling a line after the kitchen started: stock unchanged, logged as void-after-prep waste', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    const id = t.linesOf(order.id)[0].id;
    await t.service.updateItemStatus('r-1', order.id, 'u-1', id, 'preparing');
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      id,
      { reason: 'kitchen_error' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    expect(
      t.stock.ledger.map((r) => [r.kind, r.qtyBase, r.reasonCode]),
    ).toEqual([
      ['sale', '-240.000', null],
      ['sale_reversal', '240.000', null],
      ['waste', '-240.000', 'void_after_prep'],
    ]);
  });

  it('removing a pending line returns it', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    await t.service.removeItemFromOrder(
      'r-1',
      order.id,
      'u-1',
      t.linesOf(order.id)[0].id,
    );
    expect(t.stock.stockOf('paneer')).toBe('5000.000');
  });

  it('cancelling the whole order returns pending lines and wastes started ones', async () => {
    const t = setup();
    const { order } = await t.create([
      t.line('m-tikka', 1),
      t.line('m-tikka', 2),
    ]);
    const [a] = t.linesOf(order.id);
    await t.service.updateItemStatus('r-1', order.id, 'u-1', a.id, 'preparing');
    await t.service.updateOrderStatus(
      'r-1',
      order.id,
      'u-1',
      { status: 'cancelled' } as never,
      MANAGER,
    );
    // 120 g was started (waste), 240 g came back.
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
    expect(
      t.stock.ledger.filter((r) => r.kind === 'waste').map((r) => r.qtyBase),
    ).toEqual(['-120.000']);
  });

  it('completing, recalling and completing again change nothing', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2)]);
    await t.service.updateOrderStatus(
      'r-1',
      order.id,
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    t.db.orders[0].actualCompletionTime = new Date();
    await t.service.recallOrder('r-1', order.id, 'u-1', {}, MANAGER);
    await t.service.updateOrderStatus(
      'r-1',
      order.id,
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    expect(t.stock.ledger).toHaveLength(1);
  });

  it('a started order a manager closes unpaid: only ready lines served (QA P2-4), stock taken once', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    const [a] = t.linesOf(order.id);
    await t.service.updateItemStatus('r-1', order.id, 'u-1', a.id, 'preparing');
    expect(t.db.orders[0].status).toBe('preparing');
    await t.service.updateOrderStatus(
      'r-1',
      order.id,
      'u-1',
      { status: 'completed', closeUnpaid: true } as never,
      MANAGER,
    );
    expect(t.db.orders[0].status).toBe('completed');
    // Neither line was finished: closing never marks them served.
    expect(t.linesOf(order.id).map((l) => l.status)).toEqual([
      'preparing',
      'pending',
    ]);
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    expect(t.stock.ledger).toHaveLength(1);
  });

  it('a retried create with the same idempotency key takes nothing twice', async () => {
    const t = setup();
    const body = [t.line('m-tikka', 2)];
    const first = await t.create(body, { idempotencyKey: 'k-1' });
    const again = await t.create(body, { idempotencyKey: 'k-1' });
    expect(again.order.id).toBe(first.order.id);
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    expect(t.stock.ledger).toHaveLength(1);
  });

  it('a recipe edited mid-service: open lines keep their version, new lines use the new one', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 1)]);
    const r = t.stock.recipes.find((x) => x.id === 'r-tikka')!;
    r.version = 2;
    r.lines = [{ inventoryItemId: 'paneer', qtyBase: '150' }];
    // The old line goes to 2: +1 × 120 g (its pinned v1), not 150 g.
    await t.service.updateItemQuantity('r-1', order.id, 'u-1', {
      itemId: t.linesOf(order.id)[0].id,
      quantity: 2,
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
    await t.service.addItemsToOrder('r-1', order.id, 'u-1', {
      items: [t.line('m-tikka')],
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('4610.000');
    expect(t.stock.ledger.map((x) => x.recipeVersion)).toEqual([1, 1, 2]);
  });

  it('a QR order consumes nothing until it is accepted', async () => {
    const t = setup();
    t.db.orders.push({
      id: 'o-qr',
      businessId: 'r-1',
      orderNumber: 'ORD-QR',
      orderSource: 'customer_qr',
      status: 'pending_approval',
      paymentStatus: 'pending',
      items: [
        {
          id: 'q-1',
          menuItemId: 'm-tikka',
          name: 'Paneer Tikka',
          quantity: 1,
          basePrice: 299,
          totalPrice: 299,
          status: 'pending',
        },
      ],
      pricing: {
        subtotal: 299,
        total: 299,
        taxAmount: 0,
        taxRate: 0,
        discountAmount: 0,
      },
      timestamps: {},
      auditTrail: [],
      deletedAt: null,
    });
    await t.service.acceptQrOrder('r-1', 'o-qr', 'u-1', MANAGER);
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
  });

  it('a no-kitchen line (created ready) returns its stock on remove and cancel, never waste', async () => {
    const t = setup();
    const { order } = await t.create([
      t.line('m-coke', 2),
      t.line('m-coke', 1),
      t.line('m-tikka'),
    ]);
    const [a, b] = t.linesOf(order.id);
    expect(a.status).toBe('ready');
    expect(t.stock.stockOf('cans')).toBe('21.000');
    await t.service.removeItemFromOrder('r-1', order.id, 'u-1', a.id);
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      b.id,
      { reason: 'customer_changed_mind' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('cans')).toBe('24.000');
    expect(t.stock.ledger.filter((r) => r.kind === 'waste')).toHaveLength(0);
  });

  it('a line the kitchen moved to ready is waste when cancelled', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka'), t.line('m-water')]);
    const id = t.linesOf(order.id)[0].id;
    await t.service.updateItemStatus('r-1', order.id, 'u-1', id, 'ready');
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      id,
      { reason: 'kitchen_error' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('4880.000');
    expect(t.stock.ledger.filter((r) => r.kind === 'waste')).toHaveLength(1);
  });

  it('an order recalled before its lines were pinned is never deducted on a re-complete', async () => {
    const t = setup();
    t.db.orders.push({
      id: 'o-old',
      businessId: 'r-1',
      orderNumber: 'ORD-OLD',
      status: 'ready',
      paymentStatus: 'pending',
      items: [
        {
          id: 'old-1',
          menuItemId: 'm-tikka',
          name: 'Paneer Tikka',
          quantity: 1,
          basePrice: 299,
          totalPrice: 299,
          status: 'ready',
        },
      ],
      pricing: {
        subtotal: 299,
        total: 299,
        taxAmount: 0,
        taxRate: 0,
        discountAmount: 0,
      },
      timestamps: { recalledAt: '2026-10-09T00:00:00.000Z' },
      auditTrail: [],
      deletedAt: null,
    });
    await t.service.updateOrderStatus(
      'r-1',
      'o-old',
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(t.stock.ledger).toHaveLength(0);
  });

  it('an item with no recipe moves nothing', async () => {
    const t = setup();
    await t.create([t.line('m-water', 3)]);
    expect(t.stock.ledger).toHaveLength(0);
  });
});

describe('optional at every level (D24, BE-INV-32)', () => {
  it('feature off: create and complete move nothing and never 86', async () => {
    const t = setup({ features: [], stock: { paneer: '0' } });
    const { order } = await t.create([t.line('m-tikka', 2)]);
    await t.service.updateOrderStatus(
      'r-1',
      order.id,
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(t.stock.ledger).toHaveLength(0);
    expect(t.stock.stockOf('paneer')).toBe('0.000');
    expect(t.linesOf(order.id)[0].stock).toBeUndefined();
  });

  it('deductFromSales off: no recipe movements', async () => {
    const t = setup({ inventorySettings: { deductFromSales: false } });
    await t.create([t.line('m-tikka', 2)]);
    expect(t.stock.ledger).toHaveLength(0);
  });

  it('turned off with a consumed open line: the cancel still returns it', async () => {
    const t = setup();
    const { order } = await t.create([t.line('m-tikka', 2), t.line('m-water')]);
    (t.db.restaurants[0] as any).enabledFeatures = [];
    const r = t.stock.client.business.findUnique as jest.Mock;
    r.mockResolvedValue({ id: 'r-1', enabledFeatures: [], settings: {} });
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      t.linesOf(order.id)[0].id,
      { reason: 'customer_changed_mind' } as never,
      MANAGER,
    );
    expect(t.stock.stockOf('paneer')).toBe('5000.000');
  });
});

describe('one outlet read per create (perf PR 2)', () => {
  it('feature off: the stock reconcile is skipped for a new order', async () => {
    const t = setup({ features: [] });
    const consumption = (t.service as any).orderConsumption;
    const reconcile = jest.spyOn(consumption, 'reconcile');
    await t.create([t.line('m-tikka', 2)]);
    expect(reconcile).not.toHaveBeenCalled();
    expect(t.stock.ledger).toHaveLength(0);
  });

  it('feature on: the reconcile gets the flags read with the outlet (no second read) and still pins stock', async () => {
    const t = setup();
    const consumption = (t.service as any).orderConsumption;
    const reconcile = jest.spyOn(consumption, 'reconcile');
    const { order } = await t.create([t.line('m-tikka', 2)]);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][5]).toMatchObject({
      enabled: true,
      consumes: true,
    });
    expect(t.linesOf(order.id)[0].stock).toBeDefined();
    expect(t.stock.stockOf('paneer')).toBe('4760.000');
  });
});

describe('auto-86 (BE-INV-08, D5)', () => {
  it('Paneer 100 g, Tikka needs 120 g: out; POS refuses without the override, sells with it', async () => {
    const t = setup({ stock: { paneer: '100' } });
    await t.restate();
    expect(t.stock.states).toContainEqual(
      expect.objectContaining({
        menuItemId: 'm-tikka',
        optionId: '',
        state: 'out',
      }),
    );

    const refused = await t
      .create([t.line('m-tikka')])
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'ITEM_OUT_OF_STOCK',
      details: { lineIndex: 0, menuItemId: 'm-tikka', overridable: true },
    });
    expect(t.stock.ledger).toHaveLength(0);

    const { order } = await t.create([
      t.line('m-tikka', 1, { stockOverride: true }),
    ]);
    // Sales never block on the number (D4): −20 g, "Count needed".
    expect(t.stock.stockOf('paneer')).toBe('-20.000');
    expect(t.linesOf(order.id)[0].stockOverride).toBe(true);
    expect(t.stock.ledger[0]).toMatchObject({ stockOverride: true });
  });

  it('QR and online block an out line with no override', async () => {
    const t = setup({ stock: { paneer: '100' } });
    await t.restate();
    const call = t.availability.checkLines(
      'r-1',
      'qr',
      [
        {
          lineIndex: 0,
          menuItemId: 'm-tikka',
          name: 'Paneer Tikka',
          optionIds: [],
          stockOverride: true,
        },
      ],
      new Map(),
    );
    await expect(call).rejects.toMatchObject({
      response: {
        code: 'ITEM_OUT_OF_STOCK',
        details: { overridable: false, menuItemId: 'm-tikka' },
      },
    });
  });

  it('restocking clears the stock state and emits it; a manual sold-out still wins', async () => {
    const t = setup({ stock: { paneer: '100' } });
    await t.restate();
    t.stock.setStock('paneer', '1100');
    const changes = await t.restate();
    expect(changes).toContainEqual({
      menuItemId: 'm-tikka',
      optionId: '',
      state: 'ok',
      portions: 9,
    });
    // The manual flag is a separate gate (ORDER_ITEM_INVALID), never cleared by stock.
    await expect(t.create([t.line('m-off')])).rejects.toMatchObject({
      response: { code: 'ORDER_ITEM_INVALID' },
    });
  });

  it('a sale that runs an ingredient out emits catalog:stock_state after commit', async () => {
    const t = setup({ stock: { paneer: '240' } });
    await t.create([t.line('m-tikka', 2)]);
    expect(t.events.emit).toHaveBeenCalledWith(
      'catalog.stock_state',
      expect.objectContaining({
        businessId: 'r-1',
        changes: [
          expect.objectContaining({ menuItemId: 'm-tikka', state: 'out' }),
        ],
      }),
    );
  });

  it('raising the quantity of an out dish needs the same confirm', async () => {
    const t = setup({ stock: { paneer: '240' } });
    const { order } = await t.create([t.line('m-tikka', 2)]);
    const id = t.linesOf(order.id)[0].id;
    await expect(
      t.service.updateItemQuantity('r-1', order.id, 'u-1', {
        itemId: id,
        quantity: 3,
      } as never),
    ).rejects.toMatchObject({
      response: { code: 'ITEM_OUT_OF_STOCK', details: { overridable: true } },
    });
    await t.service.updateItemQuantity('r-1', order.id, 'u-1', {
      itemId: id,
      quantity: 3,
      stockOverride: true,
    } as never);
    expect(t.stock.stockOf('paneer')).toBe('-120.000');
  });

  it('availability off for POS: nothing is checked', async () => {
    const t = setup({
      stock: { paneer: '0' },
      inventorySettings: { availability: { pos: 'off' } },
    });
    await t.restate();
    await expect(t.create([t.line('m-tikka')])).resolves.toBeDefined();
  });
});

describe('returns come back at the cost the sale took (phase A follow-up)', () => {
  // Sold 120 g at avg ₹0.38 (−₹45.60); then 4,880 g received at ₹0.42 moves
  // the average to (4,880 × 0.38 + 4,880 × 0.42) / 9,760 = ₹0.40.
  async function soldThenRepriced(
    opts: {
      paneerAvg?: string;
      gramsPerTikka?: string;
      receiveCost?: string;
    } = {},
  ) {
    const t = setup({ paneerAvg: opts.paneerAvg });
    if (opts.gramsPerTikka) {
      t.stock.recipes.find((r) => r.id === 'r-tikka')!.lines = [
        { inventoryItemId: 'paneer', qtyBase: opts.gramsPerTikka },
      ];
    }
    const { order } = await t.create([t.line('m-tikka', 1), t.line('m-water')]);
    const onHand = t.stock.stockOf('paneer');
    await postMovements(t.stock.client, 'r-1', [
      {
        inventoryItemId: 'paneer',
        kind: 'receive',
        qtyBase: dec(onHand),
        unitCostBase: dec(opts.receiveCost ?? '0.42'),
        sourceType: 'manual',
        performedBy: 'Asha',
      },
    ]);
    const lineId = t.linesOf(order.id)[0].id;
    return { t, order, lineId };
  }

  it("cancelling a pending line: the reversal is valued at the sale's ₹0.38, not today's ₹0.40", async () => {
    const { t, order, lineId } = await soldThenRepriced();
    expect(t.stock.avgOf('paneer')).toBe('0.400000');
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      lineId,
      { reason: 'customer_changed_mind' } as never,
      MANAGER,
    );
    const sale = t.stock.ledger.find((r) => r.kind === 'sale')!;
    const back = t.stock.ledger.find((r) => r.kind === 'sale_reversal')!;
    expect(sale).toMatchObject({ unitCostBase: '0.380000', value: '-45.60' });
    expect(back).toMatchObject({
      orderLineId: lineId,
      qtyBase: '120.000',
      unitCostBase: '0.380000',
      value: '45.60',
    });
    expect(t.stock.stockOf('paneer')).toBe('9880.000');
    // Blended into the average at 0.38: (9,760 × 0.40 + 120 × 0.38) / 9,880.
    expect(t.stock.avgOf('paneer')).toBe('0.399757');
    // A return is not a purchase: the last cost stays the receipt's.
    expect(t.stock.lastCostOf('paneer')).toBe('0.420000');
  });

  it('the sale cost is the stored unit cost, not value ÷ qty: a 3 g sale at ₹0.123457 comes back at 0.123457', async () => {
    // 3 g × 0.123457 = ₹0.370371 → value −₹0.37; 0.37 / 3 would be 0.123333.
    const { t, order, lineId } = await soldThenRepriced({
      paneerAvg: '0.123457',
      gramsPerTikka: '3',
      receiveCost: '0.2',
    });
    const sale = t.stock.ledger.find((r) => r.kind === 'sale')!;
    expect(sale).toMatchObject({ unitCostBase: '0.123457', value: '-0.37' });
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      lineId,
      { reason: 'customer_changed_mind' } as never,
      MANAGER,
    );
    expect(
      t.stock.ledger.find((r) => r.kind === 'sale_reversal'),
    ).toMatchObject({ qtyBase: '3.000', unitCostBase: '0.123457' });
  });

  it('cancelled after prep: reversal and waste both at the current ₹0.40, so they net to zero and the average stays put', async () => {
    const { t, order, lineId } = await soldThenRepriced();
    await t.service.updateItemStatus(
      'r-1',
      order.id,
      'u-1',
      lineId,
      'preparing',
    );
    await t.service.cancelItem(
      'r-1',
      order.id,
      'u-1',
      lineId,
      { reason: 'kitchen_error' } as never,
      MANAGER,
    );
    const back = t.stock.ledger.find((r) => r.kind === 'sale_reversal')!;
    const waste = t.stock.ledger.find((r) => r.kind === 'waste')!;
    expect(back).toMatchObject({
      qtyBase: '120.000',
      unitCostBase: '0.400000',
      value: '48.00',
    });
    expect(waste).toMatchObject({
      reasonCode: 'void_after_prep',
      qtyBase: '-120.000',
      unitCostBase: '0.400000',
      value: '-48.00',
    });
    expect(dec(back.value).add(dec(waste.value)).toFixed(2)).toBe('0.00');
    // The pair is not a purchase or a return: the average is unchanged.
    expect(t.stock.avgOf('paneer')).toBe('0.400000');
    expect(t.stock.lastCostOf('paneer')).toBe('0.420000');
    // The food really went: stock as after the sale plus the receipt.
    expect(t.stock.stockOf('paneer')).toBe('9760.000');
  });
});
