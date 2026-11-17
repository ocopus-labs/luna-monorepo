// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// OrderService on the in-memory money db (same harness as order-money.spec).
// Covers BE-29 (approval policy), BE-ORD-05 (KDS query), BE-ORD-02/BE-47
// (list filters), BE-ORD-01 (summary), BE-ORD-04 (audit names) and BE-DR-05
// (default target time).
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
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { Logger } from '@nestjs/common';
import { OrderService } from './order.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import {
  DEFAULT_ORDER_TARGET_MINUTES,
  defaultTargetMinutes,
} from './order-target-time';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MANAGER = { role: 'manager' };
const STAFF = { role: 'staff' };

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Item',
      quantity: 1,
      basePrice: 100,
      totalPrice: 100,
      status: 'pending',
    },
  ],
  pricing: { subtotal: 100, taxAmount: 0, discountAmount: 0, total: 100 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  auditTrail: [],
  ...overrides,
});

function setup(
  seed: { orders?: any[]; payments?: any[]; prepTime?: number } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    tables: [],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: [] },
    ],
  });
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
  db.client.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  const menu = {
    items: [
      {
        id: 'm-1',
        name: 'Item',
        price: 50,
        isAvailable: true,
        categoryId: 'c-1',
        ...(seed.prepTime !== undefined && { preparationTime: seed.prepTime }),
      },
      {
        id: 'm-2',
        name: 'Slow',
        price: 50,
        isAvailable: true,
        categoryId: 'c-1',
        preparationTime: 40,
      },
    ],
    categories: [],
    modifierGroups: [],
  };
  const events = { emit: jest.fn() };
  const service = orderServiceWithPacks(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never,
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
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return { db, service, order, created, events };
}

const codeOf = (err: any) => err?.getResponse?.()?.code;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('BE-29 approval policy', () => {
  it('STAFF cannot accept through PATCH …/status: 403 ORDER_APPROVAL_REQUIRES_MANAGER, nothing written', async () => {
    const { service, order } = setup();
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'active' } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(order().status).toBe('pending_approval');
  });

  it('STAFF cannot reject through PATCH …/status either', async () => {
    const { service, order } = setup();
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'cancelled' } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(order().status).toBe('pending_approval');
  });

  it('a caller with no role (MCP / assistant) is refused too (fails closed)', async () => {
    const { service } = setup();
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-1', { status: 'active' } as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
  });

  it('STAFF still move accepted orders along (no change for active → preparing)', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ status: 'active' })],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'preparing' } as never,
      STAFF,
    );
    expect(order().status).toBe('preparing');
  });

  it('MANAGER accepts: the order becomes active with confirmedAt', async () => {
    const { service, order } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
    expect(order().timestamps.confirmedAt).toBeDefined();
  });

  it('records who accepted it (PUSH-05: "Order ready" goes to the acceptor)', async () => {
    const { service, order } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().acceptedById).toBe('u-1');
  });

  it('accepting through the generic PATCH …/status records the acceptor too', async () => {
    const { service, order } = setup();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-7',
      { status: 'active' } as never,
      MANAGER,
    );
    expect(order().status).toBe('active');
    expect(order().acceptedById).toBe('u-7');
  });

  it('a lost race (decided by someone else under the lock) leaves no acceptor', async () => {
    const { db, service, order } = setup();
    db.onLock('orders', () => Object.assign(order(), { status: 'cancelled' }));
    await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER)
      .catch(() => undefined);
    expect(order().acceptedById).toBeUndefined();
  });

  it('a reject records no acceptor', async () => {
    const { service, order } = setup();
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Kitchen closed', MANAGER);
    expect(order().acceptedById).toBeUndefined();
  });

  it('a second accept gets 409 ORDER_ALREADY_DECIDED', async () => {
    const { service } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-2', MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(err.getResponse().details).toEqual({ status: 'active' });
  });

  it('concurrent: another manager rejects while we wait for the lock → our accept is a 409', async () => {
    const { db, service, order } = setup();
    db.onLock('orders', () => Object.assign(order(), { status: 'cancelled' }));
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(order().status).toBe('cancelled');
  });

  it('reject on an already-accepted order does NOT cancel it (409)', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ status: 'preparing' })],
    });
    const err = await service
      .rejectQrOrder('r-1', 'o-1', 'u-1', 'nope', MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(order().status).toBe('preparing');
  });

  it('MANAGER rejects with a reason: cancelled and audited', async () => {
    const { service, order } = setup();
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Kitchen closed', MANAGER);
    expect(order().status).toBe('cancelled');
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.status_cancelled',
      details: expect.objectContaining({ reason: 'Kitchen closed' }),
    });
  });

  it('rejecting a prepaid order still asks for the refund first', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-1',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          method: 'upi',
          status: 'completed',
        },
      ],
    });
    const err = await service
      .rejectQrOrder('r-1', 'o-1', 'u-1', undefined, MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('REFUND_REQUIRED');
    expect(order().status).toBe('pending_approval');
  });
});

describe('BE-ORD-05 kitchen view of GET /orders/active', () => {
  const statusesQueried = (findMany: jest.Mock) =>
    findMany.mock.calls[0][0].where.status.in as string[];

  const stub = () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const { service } = setup();
    (service as any).prisma = {
      order: { findMany },
      kitchenStation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    return { service, findMany };
  };

  it('default (POS, approval prompt) keeps pending_approval', async () => {
    const { service, findMany } = stub();
    await service.getActiveOrders('r-1');
    expect(statusesQueried(findMany)).toContain('pending_approval');
    expect(findMany.mock.calls[0][0].where.businessId).toBe('r-1');
  });

  it('excludePendingApproval=true leaves it out', async () => {
    const { service, findMany } = stub();
    await service.getActiveOrders('r-1', undefined, {
      excludePendingApproval: true,
    });
    expect(statusesQueried(findMany)).toEqual([
      'active',
      'preparing',
      'ready',
      'serving',
    ]);
  });

  it('a station view implies it', async () => {
    const { service, findMany } = stub();
    await service.getActiveOrders('r-1', 'st-1');
    expect(statusesQueried(findMany)).not.toContain('pending_approval');
  });

  it('CQ-23 (CE-4): kitchen views leave out a bill refunded in full; the till keeps it', async () => {
    const kitchen = stub();
    await kitchen.service.getActiveOrders('r-1', undefined, {
      excludePendingApproval: true,
    });
    expect(kitchen.findMany.mock.calls[0][0].where.paymentStatus).toEqual({
      not: 'refunded',
    });
    const station = stub();
    await station.service.getActiveOrders('r-1', 'st-1');
    expect(station.findMany.mock.calls[0][0].where.paymentStatus).toEqual({
      not: 'refunded',
    });
    const till = stub();
    await till.service.getActiveOrders('r-1');
    expect(till.findMany.mock.calls[0][0].where.paymentStatus).toBeUndefined();
  });
});

describe('order reads carry only the table display fields', () => {
  // The full table row holds the QR token, the stored QR image and the
  // session's PIN and device HMACs; staff (STAFF, ACCOUNTANT, KDS) get none.
  const DISPLAY = {
    id: true,
    tableNumber: true,
    displayName: true,
    capacity: true,
    status: true,
  };

  const rows = [
    { id: 'o-1', tableId: 't-1', staffId: 'u-1', customerInfo: {} },
    { id: 'o-2', tableId: null, staffId: 'u-1', customerInfo: {} },
  ];
  const relations = () => ({
    table: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 't-1', tableNumber: 'T1', status: 'x' }]),
    },
    user: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'u-1', name: 'Asha', email: 'a@x' }]),
    },
  });

  it('GET /orders/active (POS, KDS) selects the display columns only, tenant-scoped', async () => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const rel = relations();
    const { service } = setup();
    (service as any).prisma = {
      order: { findMany },
      ...rel,
      kitchenStation: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const { orders } = await service.getActiveOrders('r-1');
    const tableArgs = rel.table.findMany.mock.calls[0][0];
    expect(tableArgs.select).toEqual(DISPLAY);
    expect(tableArgs.where).toEqual({
      id: { in: ['t-1'] },
      businessId: 'r-1',
    });
    expect(orders[0]).toMatchObject({
      table: { id: 't-1' },
      staff: { id: 'u-1', name: 'Asha' },
    });
    expect(orders[1]).toMatchObject({ table: null });
  });

  it('GET /orders and GET /orders/:id select the display columns only', async () => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const count = jest.fn().mockResolvedValue(0);
    const findFirst = jest.fn().mockResolvedValue(null);
    const rel = relations();
    const { service } = setup();
    (service as any).prisma = { order: { findMany, count, findFirst }, ...rel };
    await service.getOrders('r-1', { limit: 20, offset: 0 });
    expect(rel.table.findMany.mock.calls[0][0].select).toEqual(DISPLAY);
    await service.getOrderById('r-1', 'o-1').catch(() => undefined);
    await service.getOrderByNumber('r-1', 'ORD-1').catch(() => undefined);
    for (const [args] of findFirst.mock.calls) {
      expect(args.include.table).toEqual({ select: DISPLAY });
    }
    expect(findFirst).toHaveBeenCalledTimes(2);
  });
});

describe('order list reads (perf PR 2)', () => {
  it('list and KDS leave out the audit trail and feedback (not in the list contract)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn();
    const { service } = setup();
    (service as any).prisma = {
      order: { findMany, count },
      kitchenStation: { findFirst: jest.fn() },
    };
    await service.getOrders('r-1', { limit: 20, offset: 0 });
    await service.getActiveOrders('r-1');
    for (const [args] of findMany.mock.calls) {
      expect(args.omit).toEqual({ auditTrail: true, feedback: true });
      expect(args.include).toBeUndefined();
    }
  });

  it('no relation query when no listed order has a table or a staff member', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'o-1', tableId: null, staffId: null }]);
    const rel = {
      table: { findMany: jest.fn() },
      user: { findMany: jest.fn() },
    };
    const { service } = setup();
    (service as any).prisma = {
      order: { findMany, count: jest.fn() },
      ...rel,
    };
    const { orders } = await service.getOrders('r-1', {
      limit: 20,
      offset: 0,
    });
    expect(rel.table.findMany).not.toHaveBeenCalled();
    expect(rel.user.findMany).not.toHaveBeenCalled();
    expect(orders[0]).toMatchObject({ table: null, staff: null });
  });

  it('a first page that is not full is the total; a full page or a later page counts', async () => {
    const one = [{ id: 'o-1', tableId: null, staffId: null }];
    const count = jest.fn().mockResolvedValue(57);
    const findMany = jest.fn().mockResolvedValue(one);
    const { service } = setup();
    (service as any).prisma = { order: { findMany, count } };
    await expect(
      service.getOrders('r-1', { limit: 20, offset: 0 }),
    ).resolves.toMatchObject({ total: 1 });
    expect(count).not.toHaveBeenCalled();
    await expect(
      service.getOrders('r-1', { limit: 1, offset: 0 }),
    ).resolves.toMatchObject({ total: 57 });
    await expect(
      service.getOrders('r-1', { limit: 20, offset: 20 }),
    ).resolves.toMatchObject({ total: 57 });
    expect(count).toHaveBeenCalledTimes(2);
  });
});

describe('GET …/orders/counts (perf PR 2)', () => {
  const run = async (offlineReview: boolean, row: Record<string, number>) => {
    const queryRaw = jest.fn().mockResolvedValue([row]);
    const { service } = setup();
    (service as any).prisma = { $queryRaw: queryRaw };
    const out = await service.getOrderCounts('r-1', { offlineReview });
    return { out, sql: queryRaw.mock.calls[0][0], calls: queryRaw.mock.calls };
  };

  it('one tenant-scoped statement for the badges', async () => {
    const { out, sql, calls } = await run(false, {
      pending_approval: 3,
      open: 7,
    });
    expect(calls).toHaveLength(1);
    expect(out).toEqual({ pendingApproval: 3, open: 7, offlineReview: null });
    expect(sql.text).toContain('o.business_id = $1');
    expect(sql.values[0]).toBe('r-1');
    expect(sql.text).not.toContain('audit_logs');
  });

  it('with the offline review count, every subquery is scoped to the same business', async () => {
    const { out, sql } = await run(true, {
      pending_approval: 0,
      open: 1,
      offline_review: 4,
    });
    expect(out.offlineReview).toBe(4);
    expect(sql.text).toContain('r.business_id = $');
    expect(sql.text).toContain('a.business_id = $');
    // Every business id bound is this one.
    const ids = sql.values.filter(
      (v: unknown) => typeof v === 'string' && v.startsWith('r-'),
    );
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ids)).toEqual(new Set(['r-1']));
  });
});

describe('GET /orders filters (BE-47, BE-ORD-02)', () => {
  it('builds a tenant-scoped where with payment status and a completion window', async () => {
    // A full page, so the total is counted with the same where.
    const findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'o-1', tableId: null, staffId: null }]);
    const count = jest.fn().mockResolvedValue(0);
    const { service } = setup();
    (service as any).prisma = { order: { findMany, count } };
    const from = new Date('2026-10-01T00:00:00+05:30');
    const to = new Date('2026-10-02T00:00:00+05:30');
    await service.getOrders('r-1', {
      paymentStatus: 'refunded',
      completedFrom: from,
      completedTo: to,
      limit: 1,
      offset: 0,
    });
    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      businessId: 'r-1',
      deletedAt: null,
      paymentStatus: 'refunded',
      actualCompletionTime: { gte: from, lt: to },
    });
    expect(args.orderBy[0]).toEqual({ actualCompletionTime: 'desc' });
    expect(count.mock.calls[0][0].where).toEqual(args.where);
  });
});

describe('BE-ORD-01 GET /orders/summary', () => {
  it('maps the aggregate row and nets refunds; the SQL is tenant-scoped and carries the filters', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValue([
        { count: 7n, revenue_orders: 4n, gross: '1000.505', refunds: '120.2' },
      ]);
    const { service } = setup();
    (service as any).prisma = { $queryRaw: queryRaw };
    const result = await service.getOrdersSummary('r-1', {
      status: 'completed',
      orderType: 'takeaway',
    });
    expect(result.summary).toEqual({
      count: 7,
      revenueOrders: 4,
      gross: 1000.51,
      refunds: 120.2,
      net: 880.31,
    });
    const sql = queryRaw.mock.calls[0][0];
    expect(sql.values).toEqual(
      expect.arrayContaining(['r-1', 'completed', 'takeaway']),
    );
    expect(sql.sql).toContain('o.business_id = ?');
    expect(sql.sql).toContain("rf.status = 'completed'");
  });

  it('no matching orders → zeros', async () => {
    const { service } = setup();
    (service as any).prisma = { $queryRaw: jest.fn().mockResolvedValue([]) };
    const { summary } = await service.getOrdersSummary('r-1');
    expect(summary).toEqual({
      count: 0,
      revenueOrders: 0,
      gross: 0,
      refunds: 0,
      net: 0,
    });
  });
});

describe('BE-ORD-04 actor names in auditTrail', () => {
  it('resolves user ids to names and labels non-user actors', async () => {
    const { service } = setup();
    const userFindMany = jest
      .fn()
      .mockResolvedValue([{ id: 'u-1', name: 'Asha' }]);
    (service as any).prisma = {
      order: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'o-1',
          auditTrail: [
            { action: 'order.create', performedBy: 'customer' },
            { action: 'order.status_active', performedBy: 'u-1' },
            { action: 'payment', performedBy: 'razorpay' },
            { action: 'x', performedBy: 'u-gone' },
          ],
        }),
      },
      user: { findMany: userFindMany },
    };
    const { order } = await service.getOrderById('r-1', 'o-1');
    expect((order.auditTrail as any[]).map((e) => e.performedByName)).toEqual([
      'Customer',
      'Asha',
      'Razorpay',
      null,
    ]);
    expect(userFindMany.mock.calls[0][0].where.id.in.sort()).toEqual([
      'u-1',
      'u-gone',
    ]);
  });
});

describe('BE-DR-05 default target time', () => {
  it('pure rule: request, else longest prep, else 15 min', () => {
    const menu = [
      { id: 'a', preparationTime: 10 },
      { id: 'b', preparationTime: 25 },
      { id: 'c' },
    ];
    expect(defaultTargetMinutes(30, ['a'], menu)).toBe(30);
    expect(defaultTargetMinutes(undefined, ['a', 'b', 'c'], menu)).toBe(25);
    expect(defaultTargetMinutes(0, ['c'], menu)).toBe(
      DEFAULT_ORDER_TARGET_MINUTES,
    );
    expect(defaultTargetMinutes(99999, [], menu)).toBe(1440);
  });

  const dto = (extra: Record<string, unknown> = {}) =>
    ({
      orderType: 'takeaway',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 }],
      ...extra,
    }) as never;

  const minutesFromNow = (d: Date) =>
    Math.round((d.getTime() - Date.now()) / 60000);

  it('POS order without estimatedMinutes gets the 15 min default', async () => {
    const { service, created } = setup({ orders: [] });
    await service.createOrder('r-1', 'u-1', 'Staff', dto(), {
      actorRole: 'staff',
    });
    expect(minutesFromNow(created[0].estimatedCompletionTime)).toBe(15);
  });

  it('uses the longest line prep time', async () => {
    const { service, created } = setup({ orders: [], prepTime: 12 });
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      dto({
        items: [
          { menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 },
          { menuItemId: 'm-2', name: 'Slow', quantity: 1, basePrice: 50 },
        ],
      }),
      { actorRole: 'staff' },
    );
    expect(minutesFromNow(created[0].estimatedCompletionTime)).toBe(40);
  });

  it('an explicit estimatedMinutes wins', async () => {
    const { service, created } = setup({ orders: [], prepTime: 12 });
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      dto({ estimatedMinutes: 5 }),
      { actorRole: 'staff' },
    );
    expect(minutesFromNow(created[0].estimatedCompletionTime)).toBe(5);
  });
});
