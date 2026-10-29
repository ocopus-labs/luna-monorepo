/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- jest mock args are untyped */
// CH-10 characterisation: the order reads (getOrders and its filters, the
// summary's SQL, getActiveOrders' three views, getOrderById's actor names,
// getSalespeople), settleCloseFacts, softDelete and the stats windows. The
// branches no other spec reached, pinned before the split into
// order/queries/ and order/status/; they pass unchanged after it.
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
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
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
  ...jest.requireActual('src/lib/common'),
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('src/lib/reporting', () => ({
  ...jest.requireActual('src/lib/reporting'),
  itemSales: jest.fn(() => Promise.resolve({ items: [] })),
  menuCategoryNames: jest.fn(() => Promise.resolve(new Map())),
  markOrderSalesDays: jest.fn(() => Promise.resolve()),
}));
jest.mock('src/lib/common/utils/finance-range.util', () => ({
  ...jest.requireActual('src/lib/common/utils/finance-range.util'),
  businessFinanceContext: jest.fn(() =>
    Promise.resolve({ timeZone: 'Asia/Kolkata', currency: 'INR' }),
  ),
}));

import { itemSales, markOrderSalesDays } from 'src/lib/reporting';
import { OrderService } from './order.service';
import {
  BIZ,
  ch10Service,
  fakePrisma,
  line,
  muteLoggers,
  orderRow,
  type Row,
} from '../../../test/helpers/order-ch10-harness';

muteLoggers();

const ALL_FILTERS = {
  status: 'completed',
  paymentStatus: 'paid',
  orderType: 'dine_in',
  fromDate: new Date('2026-10-01T00:00:00.000Z'),
  toDate: new Date('2026-10-31T00:00:00.000Z'),
  completedFrom: new Date('2026-10-02T00:00:00.000Z'),
  completedTo: new Date('2026-10-03T00:00:00.000Z'),
  salesStaffId: 'u-sell',
};

describe('order list filters (CH-10 characterisation)', () => {
  it('every filter: the where, key for key, and the completion order', async () => {
    const prisma = fakePrisma({ list: [orderRow()], count: 9 });
    const { service } = ch10Service(prisma);
    const res = await service.getOrders(BIZ, {
      ...ALL_FILTERS,
      limit: 1,
      offset: 0,
    });
    const args = prisma.order.findMany.mock.calls[0][0];
    expect(JSON.stringify(args.where)).toBe(
      JSON.stringify({
        businessId: BIZ,
        deletedAt: null,
        status: 'completed',
        paymentStatus: 'paid',
        orderType: 'dine_in',
        createdAt: { gte: ALL_FILTERS.fromDate, lte: ALL_FILTERS.toDate },
        actualCompletionTime: {
          gte: ALL_FILTERS.completedFrom,
          lt: ALL_FILTERS.completedTo,
        },
        OR: [
          { salesStaffId: 'u-sell' },
          { items: { array_contains: [{ soldBy: 'u-sell' }] } },
        ],
      }),
    );
    expect(args.orderBy).toEqual([
      { actualCompletionTime: 'desc' },
      { createdAt: 'desc' },
    ]);
    expect(args).toMatchObject({ take: 1, skip: 0 });
    // A full first page counts the rest.
    expect(prisma.order.count).toHaveBeenCalledWith({ where: args.where });
    expect(res.total).toBe(9);
  });

  it('one bound of each window; a later page always counts', async () => {
    const prisma = fakePrisma({ list: [], count: 3 });
    const { service } = ch10Service(prisma);
    await service.getOrders(BIZ, {
      toDate: ALL_FILTERS.toDate,
      completedFrom: ALL_FILTERS.completedFrom,
      offset: 50,
    });
    const args = prisma.order.findMany.mock.calls[0][0];
    expect(JSON.stringify(args.where)).toBe(
      JSON.stringify({
        businessId: BIZ,
        deletedAt: null,
        createdAt: { lte: ALL_FILTERS.toDate },
        actualCompletionTime: { gte: ALL_FILTERS.completedFrom },
      }),
    );
    expect(args).toMatchObject({ take: 50, skip: 50 });
    expect(prisma.order.count).toHaveBeenCalled();
  });

  it('no filters: tenant and not deleted only, newest first, no count', async () => {
    const prisma = fakePrisma({ list: [orderRow()] });
    const { service } = ch10Service(prisma);
    const res = await service.getOrders(BIZ);
    const args = prisma.order.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ businessId: BIZ, deletedAt: null });
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
    expect(prisma.order.count).not.toHaveBeenCalled();
    expect(res.total).toBe(1);
  });

  it('empty-string filters are not applied', async () => {
    const prisma = fakePrisma({ list: [] });
    const { service } = ch10Service(prisma);
    await service.getOrders(BIZ, {
      status: '',
      paymentStatus: '',
      orderType: '',
      salesStaffId: '',
    });
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      businessId: BIZ,
      deletedAt: null,
    });
  });

  it('the summary: every filter as SQL, in order', async () => {
    const prisma = fakePrisma({
      raw: [{ count: 2, revenue_orders: 1, gross: '100.005', refunds: 10 }],
    });
    const { service } = ch10Service(prisma);
    const res = await service.getOrdersSummary(BIZ, ALL_FILTERS);
    const sql = prisma.$queryRaw.mock.calls[0][0];
    const where = sql.sql.slice(sql.sql.indexOf('WHERE o.business_id'));
    expect(where.replace(/\s+/g, ' ').trim()).toBe(
      'WHERE o.business_id = ? AND o.deleted_at IS NULL AND o.status = ? AND o.payment_status = ? AND o.order_type = ? AND o.created_at >= ? AND o.created_at <= ? AND o.actual_completion_time >= ? AND o.actual_completion_time < ? AND (o.sales_staff_id = ? OR o.items @> ?::jsonb) ) t',
    );
    expect(sql.values.slice(-10)).toEqual([
      BIZ,
      'completed',
      'paid',
      'dine_in',
      ALL_FILTERS.fromDate,
      ALL_FILTERS.toDate,
      ALL_FILTERS.completedFrom,
      ALL_FILTERS.completedTo,
      'u-sell',
      JSON.stringify([{ soldBy: 'u-sell' }]),
    ]);
    expect(res.summary).toEqual({
      count: 2,
      revenueOrders: 1,
      gross: 100.01,
      refunds: 10,
      net: 90.01,
    });
  });

  it('the summary with no filters and no row', async () => {
    const prisma = fakePrisma({ raw: [] });
    const { service } = ch10Service(prisma);
    const res = await service.getOrdersSummary(BIZ);
    const sql = prisma.$queryRaw.mock.calls[0][0];
    expect(sql.sql.replace(/\s+/g, ' ')).toContain(
      'WHERE o.business_id = ? AND o.deleted_at IS NULL ) t',
    );
    expect(res.summary).toEqual({
      count: 0,
      revenueOrders: 0,
      gross: 0,
      refunds: 0,
      net: 0,
    });
  });

  it('the badges: offline review only for managers', async () => {
    const prisma = fakePrisma({
      raw: [{ pending_approval: 2, open: 5, offline_review: 1 }],
    });
    const { service } = ch10Service(prisma);
    expect(await service.getOrderCounts(BIZ, { offlineReview: true })).toEqual({
      pendingApproval: 2,
      open: 5,
      offlineReview: 1,
    });
    expect(prisma.$queryRaw.mock.calls[0][0].sql).toContain(
      'AS offline_review',
    );
    expect(await service.getOrderCounts(BIZ, { offlineReview: false })).toEqual(
      {
        pendingApproval: 2,
        open: 5,
        offlineReview: null,
      },
    );
    expect(prisma.$queryRaw.mock.calls[1][0].sql).not.toContain(
      'offline_review',
    );
  });
});

describe('list relations (CH-10 characterisation)', () => {
  it('tables (tenant-scoped) and staff, read only for the ids present', async () => {
    const rows = [
      orderRow({ id: 'o-1', tableId: 't-1', staffId: 'u-1' }),
      orderRow({ id: 'o-2', tableId: 't-1', staffId: null }),
      orderRow({ id: 'o-3', tableId: 't-gone', staffId: 'u-gone' }),
    ];
    const prisma = fakePrisma({
      list: rows,
      tables: [{ id: 't-1', displayName: 'T1' }],
      users: [{ id: 'u-1', name: 'Asha', email: 'a@x' }],
    });
    const { service } = ch10Service(prisma);
    const res = await service.getOrders(BIZ);
    expect(prisma.table.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['t-1', 't-gone'] },
      businessId: BIZ,
    });
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['u-1', 'u-gone'] },
    });
    expect(res.orders.map((o: Row) => [o.table, o.staff])).toEqual([
      [
        { id: 't-1', displayName: 'T1' },
        { id: 'u-1', name: 'Asha', email: 'a@x' },
      ],
      [{ id: 't-1', displayName: 'T1' }, null],
      [null, null],
    ]);
  });
});

describe('active orders (CH-10 characterisation)', () => {
  const kitchenMix = () =>
    orderRow({
      items: [
        line('hot'),
        line('other', { categoryId: 'c-cold' }),
        line('nocat', { categoryId: undefined }),
        line('served', { categoryId: 'c-cold', status: 'served' }),
        line('readyhot', { status: 'ready' }),
        line('water', { readyToServe: true, status: 'ready' }),
      ],
    });

  it('the till sees pending approval too', async () => {
    const prisma = fakePrisma({ list: [orderRow()] });
    const { service } = ch10Service(prisma);
    await service.getActiveOrders(BIZ);
    expect(prisma.order.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        businessId: BIZ,
        status: {
          in: ['active', 'preparing', 'ready', 'serving', 'pending_approval'],
        },
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('an unknown station shows nothing', async () => {
    const prisma = fakePrisma({ list: [kitchenMix()], station: null });
    const { service } = ch10Service(prisma);
    expect(await service.getActiveOrders(BIZ, 'st-x')).toEqual({ orders: [] });
    expect(prisma.kitchenStation.findFirst).toHaveBeenCalledWith({
      where: { id: 'st-x', businessId: BIZ, isActive: true },
    });
    expect(prisma.order.findMany.mock.calls[0][0].where.status.in).toEqual([
      'active',
      'preparing',
      'ready',
      'serving',
    ]);
  });

  it('a station: its own lines, and what is pending elsewhere', async () => {
    const station = {
      name: 'Hot',
      displayColor: '#f00',
      categoryIds: ['c-hot'],
    };
    const coldOnly = orderRow({
      id: 'o-2',
      items: [line('c', { categoryId: 'c-cold' })],
    });
    const prisma = fakePrisma({ list: [kitchenMix(), coldOnly], station });
    const { service } = ch10Service(prisma);
    const res = await service.getActiveOrders(BIZ, 'st-1');
    expect(res.orders).toHaveLength(1);
    const o = res.orders[0] as Row;
    expect(o.items.map((i: Row) => i.id)).toEqual(['hot']);
    expect(o._stationMeta).toEqual({
      stationName: 'Hot',
      stationColor: '#f00',
      stationItemCount: 1,
      otherPendingItems: 2,
    });
  });

  it('the kitchen without a station: kitchen lines only', async () => {
    const plain = orderRow({ id: 'o-plain' });
    const onlyWater = orderRow({
      id: 'o-water',
      items: [line('w', { readyToServe: true, status: 'ready' })],
    });
    const prisma = fakePrisma({ list: [kitchenMix(), plain, onlyWater] });
    const { service } = ch10Service(prisma);
    const res = await service.getActiveOrders(BIZ, undefined, {
      excludePendingApproval: true,
    });
    expect(res.orders.map((o: Row) => [o.id, o.items.length])).toEqual([
      ['o-1', 5],
      ['o-plain', 2],
    ]);
  });
});

describe('order detail (CH-10 characterisation)', () => {
  it('names every actor and approver, never a system actor id', async () => {
    const auditTrail = [
      { action: 'a', performedBy: 'u-1' },
      { action: 'b', performedBy: 'system' },
      { action: 'c', performedBy: 'u-2', details: { approvedBy: 'u-3', x: 1 } },
      {
        action: 'd',
        performedBy: 'u-1',
        details: { discountApprovedBy: 'u-gone' },
      },
      { action: 'e', performedBy: 42 },
    ];
    const prisma = fakePrisma({
      orders: [orderRow({ auditTrail })],
      users: [
        { id: 'u-1', name: 'Asha' },
        { id: 'u-2', name: 'Ravi' },
        { id: 'u-3', name: 'Meera' },
      ],
    });
    const { service } = ch10Service(prisma);
    const res = await service.getOrderByNumber(BIZ, 'ORD-1');
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      orderNumber: 'ORD-1',
      businessId: BIZ,
      deletedAt: null,
    });
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['u-1', 'u-2', 'u-3', 'u-gone'] },
    });
    expect(JSON.stringify((res.order as Row).auditTrail)).toMatchSnapshot();
  });

  it('no user ids: no user read; unknown order: 404', async () => {
    const prisma = fakePrisma({
      orders: [orderRow({ auditTrail: [{ performedBy: 'customer' }] })],
    });
    const { service } = ch10Service(prisma);
    const res = await service.getOrderById(BIZ, 'o-1');
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect((res.order as Row).auditTrail[0].performedByName).toBeDefined();
    await expect(service.getOrderById(BIZ, 'o-x')).rejects.toThrow(
      'Order not found',
    );
  });
});

describe('salespeople (CH-10 characterisation)', () => {
  const members = [
    {
      userId: 'u-o',
      status: 'active',
      role: 'restaurant_owner',
      user: { name: ' Owner Person ' },
    },
    { userId: 'u-s', status: 'removed', role: 'staff', user: { name: null } },
    { userId: 'u-a', status: 'active', role: 'accountant', user: null },
  ];

  it('a single shop: the owner sells', async () => {
    const prisma = fakePrisma({ members, business: { franchiseId: null } });
    const { service } = ch10Service(prisma);
    expect(JSON.stringify(await service.getSalespeople(BIZ))).toMatchSnapshot();
  });

  it('a chain outlet: the owner of record does not', async () => {
    const prisma = fakePrisma({ members, business: { franchiseId: 'f-1' } });
    const { service } = ch10Service(prisma);
    const res = await service.getSalespeople(BIZ);
    expect(res.salespeople.map((s) => s.sells)).toMatchSnapshot();
  });
});

describe('settle close facts (CH-10 characterisation)', () => {
  const base = {
    id: 'o-1',
    orderType: 'dine_in',
    tableId: 't-1',
    timestamps: { servingAt: '2026-10-20T07:00:00.000Z' },
    invoicedAt: new Date('2026-10-20T08:00:00.000Z'),
    suppliedAt: null,
    createdAt: new Date('2026-10-20T06:00:00.000Z'),
  };
  const facts = (over: Row, seed: Row = {}) =>
    OrderService.settleCloseFacts(fakePrisma(seed) as never, BIZ, {
      ...base,
      ...over,
    });
  const FACTS = {
    orderType: 'dine_in',
    tableId: 't-1',
    kitchenDoneAt: '2026-10-20T07:00:00.000Z',
    settledAt: base.invoicedAt,
  };

  it.each([
    [
      'no session: the party left',
      {},
      { table: { currentSession: null } },
      { ...FACTS, partyLeft: true },
    ],
    [
      'a session we cannot date',
      {},
      { table: { currentSession: { startedAt: 5 } } },
      FACTS,
    ],
    [
      'the session names this order',
      {},
      {
        table: {
          currentSession: {
            startedAt: '2026-10-20T09:00:00.000Z',
            orderId: 'o-1',
          },
        },
      },
      FACTS,
    ],
    [
      'placed after the session started',
      {},
      { table: { currentSession: { startedAt: '2026-10-20T05:00:00.000Z' } } },
      FACTS,
    ],
    [
      'a new party sat down',
      {},
      {
        table: {
          currentSession: {
            startedAt: '2026-10-20T09:00:00.000Z',
            orderId: 'o-9',
          },
        },
      },
      { ...FACTS, partyLeft: true },
    ],
    [
      'an order we cannot date',
      { createdAt: 'x' },
      { table: { currentSession: { startedAt: '2026-10-20T09:00:00.000Z' } } },
      FACTS,
    ],
    [
      'takeaway reads nothing',
      { orderType: 'takeaway' },
      {},
      { ...FACTS, orderType: 'takeaway' },
    ],
    [
      'dine-in without a table',
      { tableId: null },
      {},
      { ...FACTS, tableId: null },
    ],
    [
      'delivery under way',
      { orderType: 'delivery', suppliedAt: base.createdAt, timestamps: null },
      { delivery: { status: 'picked_up' } },
      {
        orderType: 'delivery',
        tableId: 't-1',
        kitchenDoneAt: null,
        settledAt: base.createdAt,
        deliveryUnderWay: true,
      },
    ],
  ])('%s', async (_n, over, seed, expected) => {
    expect(await facts(over, seed)).toEqual(expected);
  });

  it('the delivery read is tenant-scoped', async () => {
    const prisma = fakePrisma({ delivery: null });
    expect(
      await OrderService.deliveryUnderWay(prisma as never, BIZ, 'o-1'),
    ).toBe(false);
    expect(prisma.delivery.findFirst).toHaveBeenCalledWith({
      where: { orderId: 'o-1', businessId: BIZ },
      select: { status: true, resolution: true },
    });
  });
});

describe('soft delete (CH-10 characterisation)', () => {
  it.each([
    ['money received', { payments: [{ status: 'completed' }] }, {}],
    ['an invoice', {}, { invoiceNumber: 'INV-1' }],
    ['a 9(5) app order', {}, { taxRegime: 'ecom_9_5' }],
  ])('refuses an order with %s', async (_n, seed, over) => {
    const prisma = fakePrisma({
      ...seed,
      orders: [orderRow({ status: 'completed', ...over })],
    });
    const { service } = ch10Service(prisma);
    await expect(service.softDelete(BIZ, 'o-1', 'u-1')).rejects.toMatchObject({
      response: { code: 'ORDER_HAS_PAYMENTS' },
    });
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an active order and a missing one', async () => {
    const { service } = ch10Service(fakePrisma());
    await expect(service.softDelete(BIZ, 'o-1', 'u-1')).rejects.toThrow(
      'Cannot delete an active order. Cancel it first.',
    );
    await expect(service.softDelete(BIZ, 'o-x', 'u-1')).rejects.toThrow(
      'Order not found',
    );
  });

  it('deletes, marks the sales day, audits with the request facts', async () => {
    const prisma = fakePrisma({
      orders: [orderRow({ status: 'cancelled' })],
      payments: [{ status: 'failed' }],
    });
    const { service } = ch10Service(prisma);
    const res = await service.softDelete(BIZ, 'o-1', 'u-1', {
      ipAddress: '10.0.0.1',
      userAgent: 'till',
    });
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-1', businessId: BIZ },
      data: { deletedAt: expect.any(Date) },
    });
    expect(markOrderSalesDays).toHaveBeenCalledWith(prisma, BIZ, ['o-1']);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        businessId: BIZ,
        userId: 'u-1',
        action: 'order.delete',
        resource: 'order',
        resourceId: 'o-1',
        details: { orderNumber: 'ORD-1' },
        ipAddress: '10.0.0.1',
        userAgent: 'till',
      },
    });
    expect(res.message).toBe('Order deleted successfully');
    expect(res.order).toMatchObject({ id: 'o-1' });
  });
});

describe('stats windows (CH-10 characterisation)', () => {
  it.each([0, -1, 1.5e9, Number.NaN, Infinity])('refuses %p days', (days) => {
    expect(() => OrderService.assertWindow(days)).toThrow(
      'days must be between 1 and',
    );
  });

  it('top items: default 5 over 7 days, a limit clamped to 1..100', async () => {
    const prisma = fakePrisma();
    const { service } = ch10Service(prisma);
    await service.getTopSellingItems(BIZ);
    await service.getTopSellingItems(BIZ, 500, 30);
    await service.getTopSellingItems(BIZ, 0);
    const limits = (itemSales as jest.Mock).mock.calls.map((c) => c[1].limit);
    expect(limits.slice(-3)).toEqual([5, 100, 1]);
  });

  it('an invalid stats day is a 400', async () => {
    const { service } = ch10Service(fakePrisma());
    await expect(service.getOrderStats(BIZ, '20-10-2026')).rejects.toThrow(
      'Invalid date',
    );
  });
});
