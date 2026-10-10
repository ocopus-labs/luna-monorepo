// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// OrderService and DisplayService on the in-memory money db (same harness as
// order-approval.spec): BE-ORD-11 daily numbers, BE-ORD-08 recall and
// BE-ORD-07 recent completions on the display queue.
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
jest.mock('src/modules/tax', () => ({ TaxService: class TaxService {} }));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
  assertBusinessPubliclyUsable: () => undefined,
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
  emitTableUpdated: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import { OrderService, RECALL_WINDOW_MINUTES } from './order.service';
import { DisplayService } from './display.service';
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const MANAGER = { role: 'manager' };
const STAFF = { role: 'staff' };
const codeOf = (err: any) => err?.getResponse?.()?.code;

const completedOrder = (
  overrides: Record<string, unknown> = {},
  minutesAgo = 3,
) => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'completed',
  paymentStatus: 'paid',
  balanceDue: 0,
  currency: 'INR',
  tableId: null,
  customerId: null,
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Item',
      quantity: 1,
      basePrice: 50,
      totalPrice: 50,
      status: 'served',
    },
    {
      id: 'i-2',
      menuItemId: 'm-1',
      name: 'Gone',
      quantity: 1,
      basePrice: 50,
      totalPrice: 50,
      status: 'cancelled',
    },
  ],
  pricing: { subtotal: 50, taxAmount: 0, discountAmount: 0, total: 50 },
  timestamps: { completedAt: 'x' },
  auditTrail: [],
  actualCompletionTime: new Date(Date.now() - minutesAgo * 60_000),
  ...overrides,
});

function setup(
  seed: { orders?: any[]; kds?: boolean; timezone?: string } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [completedOrder()],
    tables: [],
    restaurants: [
      {
        id: 'r-1',
        currency: 'INR',
        settings: {},
        timezone: seed.timezone ?? 'Asia/Kolkata',
        enabledFeatures: seed.kds === false ? [] : ['kds'],
      },
      {
        id: 'r-2',
        currency: 'INR',
        settings: {},
        timezone: 'UTC',
        enabledFeatures: [],
      },
    ],
  });
  db.client.auditLog.create = ({ data }: any) => {
    db.auditLogs.push(data);
    return Promise.resolve(data);
  };
  const created: any[] = [];
  db.client.order.create = ({ data }: any) => {
    const row = { id: `o-new-${created.length + 1}`, deletedAt: null, ...data };
    created.push(row);
    db.orders.push(row);
    return Promise.resolve(row);
  };
  db.client.customer = { findFirst: jest.fn().mockResolvedValue(null) };
  db.client.orderItem = { createMany: jest.fn() };
  db.client.outboxEvent = { create: jest.fn() };
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const menu = {
    items: [
      {
        id: 'm-1',
        name: 'Item',
        price: 50,
        isAvailable: true,
        categoryId: 'c-1',
      },
    ],
    categories: [],
    modifierGroups: [],
  };
  const events = { emit: jest.fn() };
  const service = new OrderService(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
    { getMenu: jest.fn().mockResolvedValue(menu) } as never,
    events as never,
    {} as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return { db, service, order, created, inventory, events };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('BE-ORD-11 daily order number', () => {
  const dto = {
    orderType: 'takeaway',
    items: [{ menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 }],
  } as never;

  it('POS orders get 1, 2, 3 … for the business day, inside the create transaction', async () => {
    const { service, created } = setup({ orders: [] });
    for (let i = 0; i < 3; i++) {
      await service.createOrder('r-1', 'u-1', 'Staff', dto, {
        actorRole: 'staff',
      });
    }
    expect(created.map((o) => o.dailyNumber)).toEqual([1, 2, 3]);
    expect(new Set(created.map((o) => o.businessDay)).size).toBe(1);
  });

  it('POS orders take the business day from the outlet timezone read before the transaction', async () => {
    const { service, created } = setup({ orders: [] });
    // 18:31 UTC is 00:01 IST on the 8th.
    jest.useFakeTimers({ now: new Date('2026-10-07T18:31:00Z') });
    try {
      await service.createOrder('r-1', 'u-1', 'Staff', dto, {
        actorRole: 'staff',
      });
    } finally {
      jest.useRealTimers();
    }
    expect(created[0]).toMatchObject({
      dailyNumber: 1,
      businessDay: '2026-10-08',
    });
  });

  it('restarts at the start of the business-timezone day, per business', async () => {
    const { db } = setup({ orders: [] });
    // 18:29 UTC = 23:59 IST on the 7th; 18:31 UTC = 00:01 IST on the 8th.
    const before = await assignDailyNumber(
      db.client,
      'r-1',
      new Date('2026-10-07T18:29:00Z'),
    );
    const again = await assignDailyNumber(
      db.client,
      'r-1',
      new Date('2026-10-07T18:29:30Z'),
    );
    const after = await assignDailyNumber(
      db.client,
      'r-1',
      new Date('2026-10-07T18:31:00Z'),
    );
    const other = await assignDailyNumber(
      db.client,
      'r-2',
      new Date('2026-10-07T18:29:00Z'),
    );
    expect(before).toEqual({ dailyNumber: 1, businessDay: '2026-10-07' });
    expect(again).toEqual({ dailyNumber: 2, businessDay: '2026-10-07' });
    expect(after).toEqual({ dailyNumber: 1, businessDay: '2026-10-08' });
    expect(other).toEqual({ dailyNumber: 1, businessDay: '2026-10-07' });
  });

  it('uses a timezone the caller already read, without reading the business', async () => {
    const { db } = setup({ orders: [] });
    const findUnique = jest.spyOn(db.client.restaurant, 'findUnique');
    // r-2 is stored as UTC; the caller's Asia/Kolkata wins, and nothing is read.
    const known = await assignDailyNumber(
      db.client,
      'r-2',
      new Date('2026-10-07T18:31:00Z'),
      'Asia/Kolkata',
    );
    expect(known).toEqual({ dailyNumber: 1, businessDay: '2026-10-08' });
    expect(findUnique).not.toHaveBeenCalled();
    // An unknown or missing zone falls back to UTC, as a stored one does.
    const bad = await assignDailyNumber(
      db.client,
      'r-2',
      new Date('2026-10-07T18:31:00Z'),
      'Mars/Olympus',
    );
    expect(bad.businessDay).toBe('2026-10-07');
    const none = await assignDailyNumber(
      db.client,
      'r-3',
      new Date('2026-10-07T18:31:00Z'),
      null,
    );
    expect(none.businessDay).toBe('2026-10-07');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('a rolled-back create gives its number back', async () => {
    const { db } = setup({ orders: [] });
    await db.client
      .$transaction(async (tx: any) => {
        await assignDailyNumber(tx, 'r-1');
        throw new Error('boom');
      })
      .catch(() => undefined);
    await expect(assignDailyNumber(db.client, 'r-1')).resolves.toMatchObject({
      dailyNumber: 1,
    });
  });
});

describe('BE-ORD-08 recall', () => {
  it('a manager reopens an order completed 3 min ago as ready, audited; cancelled lines stay cancelled', async () => {
    const { service, order, db, events } = setup();
    const r = await service.recallOrder(
      'r-1',
      'o-1',
      'mgr-1',
      { reason: 'Sent back' },
      MANAGER,
    );
    expect(r.message).toBe('Order recalled');
    expect(order()).toMatchObject({
      status: 'ready',
      actualCompletionTime: null,
    });
    expect(order().items.map((i: any) => i.status)).toEqual([
      'ready',
      'cancelled',
    ]);
    expect(order().timestamps.recalledAt).toEqual(expect.any(String));
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.recalled',
      performedBy: 'mgr-1',
      details: expect.objectContaining({
        previousStatus: 'completed',
        reason: 'Sent back',
      }),
    });
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'order.recalled',
      resourceId: 'o-1',
    });
    expect(events.emit).toHaveBeenCalledWith(
      'order.status_changed',
      expect.anything(),
    );
  });

  it(`refuses after ${RECALL_WINDOW_MINUTES} minutes (409 ORDER_RECALL_WINDOW_PASSED)`, async () => {
    const { service, order } = setup({
      orders: [completedOrder({}, RECALL_WINDOW_MINUTES + 1)],
    });
    const err = await service
      .recallOrder('r-1', 'o-1', 'mgr-1', {}, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('ORDER_RECALL_WINDOW_PASSED');
    expect(order().status).toBe('completed');
  });

  it('a second recall is a 409 (the conditional write saw it change)', async () => {
    const { service } = setup();
    await service.recallOrder('r-1', 'o-1', 'mgr-1', {}, MANAGER);
    const err = await service
      .recallOrder('r-1', 'o-1', 'mgr-2', {}, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('ORDER_RECALL_NOT_ALLOWED');
  });

  it('STAFF may recall from the KDS of a business with it on, not elsewhere', async () => {
    const off = setup({ kds: false });
    const e1 = await off.service
      .recallOrder('r-1', 'o-1', 's-1', { source: 'kds' }, STAFF)
      .catch((e) => e);
    expect(codeOf(e1)).toBe('ORDER_RECALL_REQUIRES_MANAGER');

    const on = setup();
    const e2 = await on.service
      .recallOrder('r-1', 'o-1', 's-1', {}, STAFF)
      .catch((e) => e);
    expect(codeOf(e2)).toBe('ORDER_RECALL_REQUIRES_MANAGER');
    await on.service.recallOrder('r-1', 'o-1', 's-1', { source: 'kds' }, STAFF);
    expect(on.order().status).toBe('ready');
  });

  it("another tenant's order is not found", async () => {
    const { service } = setup();
    await expect(
      service.recallOrder('r-2', 'o-1', 'mgr-1', {}, MANAGER),
    ).rejects.toThrow('Order not found');
  });

  it('a recall takes no stock; completing again only reconciles (a no-op, order-inventory.spec)', async () => {
    const { service, inventory } = setup();
    await service.recallOrder('r-1', 'o-1', 'mgr-1', {}, MANAGER);
    expect(inventory.reconcile).not.toHaveBeenCalled();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'mgr-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(inventory.reconcile).toHaveBeenCalledTimes(1);
  });
});

describe('BE-ORD-08 review: a recalled order only goes out by completing again', () => {
  it('cancel (any role) is refused, so STAFF can’t void a completed order via recall', async () => {
    for (const actor of [STAFF, MANAGER]) {
      const { service, order } = setup();
      await service.recallOrder('r-1', 'o-1', 's-1', { source: 'kds' }, STAFF);
      const err = await service
        .updateOrderStatus(
          'r-1',
          'o-1',
          'u-1',
          { status: 'cancelled' } as never,
          actor,
        )
        .catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_RECALL_NOT_ALLOWED');
      expect(order().status).toBe('ready');
    }
  });

  it('cancelling an item of a recalled order is refused', async () => {
    const { service, order } = setup();
    await service.recallOrder('r-1', 'o-1', 'mgr-1', {}, MANAGER);
    const err = await service
      .cancelItem(
        'r-1',
        'o-1',
        'u-1',
        'i-1',
        { reason: 'other' } as never,
        MANAGER,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_RECALL_NOT_ALLOWED');
    expect(order().items[0].status).toBe('ready');
  });

  it('completing it again leaves its old table alone (a new party may sit there)', async () => {
    const { service, db } = setup({
      orders: [
        completedOrder({
          tableId: 't-5',
          tableNumber: 'T5',
          orderType: 'dine_in',
        }),
      ],
    });
    db.tables.push({
      id: 't-5',
      restaurantId: 'r-1',
      status: 'occupied',
      currentSession: { orderId: 'o-new' },
    });
    await service.recallOrder('r-1', 'o-1', 'mgr-1', {}, MANAGER);
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'mgr-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: { orderId: 'o-new' },
    });
  });

  it('a split-off order (a new ticket) gets the next daily number', async () => {
    const { db } = setup({ orders: [] });
    const a = await assignDailyNumber(db.client, 'r-1');
    const b = await assignDailyNumber(db.client, 'r-1');
    expect(b.dailyNumber).toBe(a.dailyNumber + 1);
  });
});

describe('BE-ORD-07 display queue', () => {
  it('adds orders completed in the last 30 min by completion time; never pending_approval or older ones', async () => {
    const now = new Date('2026-10-07T12:00:00Z');
    const at = (min: number) => new Date(now.getTime() - min * 60_000);
    const rows = [
      {
        id: 'a',
        orderNumber: 'ORD-A',
        dailyNumber: 4,
        status: 'preparing',
        orderType: 'takeaway',
        updatedAt: at(1),
        actualCompletionTime: null,
      },
      {
        id: 'b',
        orderNumber: 'ORD-B',
        dailyNumber: 5,
        status: 'ready',
        orderType: 'takeaway',
        updatedAt: at(2),
        actualCompletionTime: null,
      },
      {
        id: 'c',
        orderNumber: 'ORD-C',
        dailyNumber: 2,
        status: 'completed',
        orderType: 'takeaway',
        updatedAt: at(5),
        actualCompletionTime: at(5),
      },
    ];
    const findMany = jest.fn(({ where }: any) =>
      Promise.resolve(
        where.status === 'completed'
          ? rows.filter(
              (r) =>
                r.status === 'completed' &&
                r.actualCompletionTime! >= where.actualCompletionTime.gte,
            )
          : rows.filter((r) => where.status.in.includes(r.status)),
      ),
    );
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r-1',
          name: 'Biz',
          logo: null,
          status: 'active',
        }),
      },
      order: { findMany },
    };
    const queue = await new DisplayService(prisma as never).getDisplayQueue(
      'biz',
      now,
    );
    expect(queue.orders.map((o) => [o.id, o.status, o.dailyNumber])).toEqual([
      ['a', 'preparing', 4],
      ['b', 'ready', 5],
      ['c', 'completed', 2],
    ]);
    expect(queue.orders[2].completedAt).toBe(at(5).toISOString());
    const [open, done] = findMany.mock.calls.map((c: any) => c[0].where);
    expect(open).toMatchObject({ restaurantId: 'r-1', deletedAt: null });
    expect(open.status.in).not.toContain('pending_approval');
    expect(done.actualCompletionTime.gte).toEqual(at(30));
    // No customer data is selected.
    const selected = Object.keys(findMany.mock.calls[0][0].select);
    expect(selected.some((k) => /customer|phone|name/i.test(k))).toBe(false);
  });
});
