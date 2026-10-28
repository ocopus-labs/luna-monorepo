// CH-5b characterisation: the branches of updateOrderStatus and recallOrder
// that no other spec reached (found by recording which branches the whole
// API suite executes). They pin today's behaviour before the split and must
// pass unchanged after it. OrderService on the in-memory money db, as
// order-accept-eta.spec.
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
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

const STAFF = { role: 'staff', userId: 'u-1' };
const MANAGER = { role: 'manager', userId: 'm-1' };
const codeOf = (err: any) => err?.getResponse?.()?.code;
const LOST_WRITE =
  'This order was changed by someone else. Refresh and try again.';

const posOrder = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'pos',
  orderType: 'dine_in',
  status: 'preparing',
  paymentStatus: 'pending',
  balanceDue: 300,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  riskFlags: [],
  customerInfo: null,
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Thali',
      quantity: 1,
      basePrice: 300,
      totalPrice: 300,
      status: 'preparing',
    },
  ],
  pricing: { subtotal: 300, taxAmount: 0, discountAmount: 0, total: 300 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-20T10:00:00.000Z' },
  createdAt: new Date('2026-10-20T10:00:00.000Z'),
  updatedAt: new Date('2026-10-20T10:00:00.000Z'),
  auditTrail: [],
  deletedAt: null,
  ...overrides,
});

function setup(seed: { orders?: Row[]; salesReturns?: Row[] } = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [posOrder()],
    tables: [],
    salesReturns: seed.salesReturns ?? [],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: ['kds'] },
    ],
  });
  db.client.business.findUnique = jest.fn(() =>
    Promise.resolve({
      settings: {},
      enabledFeatures: ['kds'],
    }),
  );
  // The fake answers 0 returns always; count the seeded ones here.
  db.client.salesReturn.count = jest.fn(({ where }: any) =>
    Promise.resolve(
      db.salesReturns.filter(
        (r) => r.businessId === where.businessId && r.orderId === where.orderId,
      ).length,
    ),
  );
  const updateMany = jest.spyOn(db.client.order, 'updateMany');
  const events = { emit: jest.fn() };
  const service = orderServiceWithPacks(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    { checkOrderLimit: jest.fn() } as never,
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
      getMenu: jest.fn().mockResolvedValue({ items: [] }),
    } as never,
    events as never,
    {} as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return { db, service, order, updateMany, events };
}

/** An offline cancel replayed from a STAFF device (OFF-03a / OFF-07). */
function offlineCancel(overrides: Row = {}) {
  return {
    commandId: 'cmd-1',
    online: false,
    actor: { userId: 'u-1', name: 'Asha', role: 'staff' },
    fields: {},
    flags: new Set(),
    notes: {} as Record<string, unknown>,
    noop: false,
    commit: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('updateOrderStatus: preparing → ready', () => {
  it('stamps readyAt, audits order.status_ready and emits the status change', async () => {
    const { service, order, db, events } = setup();
    const res = await service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'ready',
    } as never);
    expect(res.message).toBe('Order ready');
    expect(order().status).toBe('ready');
    expect(typeof order().timestamps.readyAt).toBe('string');
    expect(order().timestamps.servingAt).toBeUndefined();
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.status_ready',
        performedBy: 'u-1',
        details: expect.objectContaining({ previousStatus: 'preparing' }),
      }),
    );
    // A move to ready leaves the lines where the kitchen put them.
    expect(order().items[0].status).toBe('preparing');
    const audit = db.auditLogs.find((a) => a.action === 'order.ready');
    expect(audit).toMatchObject({ userId: 'u-1', resourceId: 'o-1' });
    expect(events.emit).toHaveBeenCalledWith(
      'order.status_changed',
      expect.anything(),
    );
    expect(events.emit).not.toHaveBeenCalledWith(
      'order.completed',
      expect.anything(),
    );
  });
});

describe('updateOrderStatus: the conditional write lost', () => {
  it('409 when the status write matches no row: nothing audited, no event', async () => {
    const { service, order, db, updateMany, events } = setup();
    updateMany.mockResolvedValueOnce({ count: 0 });
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-1', { status: 'ready' } as never)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.message).toBe(LOST_WRITE);
    expect(order().status).toBe('preparing');
    expect(
      db.auditLogs.find((a) => a.action === 'order.ready'),
    ).toBeUndefined();
    expect(events.emit).not.toHaveBeenCalledWith(
      'order.status_changed',
      expect.anything(),
    );
  });
});

describe('updateOrderStatus: offline cancel of an order the kitchen has (OFF-07)', () => {
  const sentOrder = () =>
    posOrder({
      status: 'active',
      items: [
        {
          id: 'i-1',
          menuItemId: 'm-1',
          name: 'Thali',
          quantity: 1,
          basePrice: 300,
          totalPrice: 300,
          status: 'pending',
          kotPrintedAt: '2026-10-20T10:01:00.000Z',
        },
      ],
    });

  it('a stale approval (approver no longer a manager): the cancel stands, flagged cancelApprovalRefused', async () => {
    const { service, order } = setup({ orders: [sentOrder()] });
    const offline = offlineCancel({
      approval: { approverId: 'm-1' },
      approvalStale: true,
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled', reason: 'Guest left' },
      STAFF,
      { offline: offline as never },
    );
    expect(order().status).toBe('cancelled');
    expect(offline.notes.cancelApprovalRefused).toBe(true);
    expect(offline.notes.cancelApprovedBy).toBeUndefined();
    expect(offline.commit).toHaveBeenCalledTimes(1);
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.status_cancelled',
        details: expect.not.objectContaining({ approvedBy: expect.anything() }),
      }),
    );
  });

  it('an approval that is not stale and no approver: 403 OFFLINE_ACTION_NOT_ALLOWED, nothing written', async () => {
    const { service, order } = setup({ orders: [sentOrder()] });
    const offline = offlineCancel({ approval: { approverId: 'm-1' } });
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-1', { status: 'cancelled' }, STAFF, {
        offline: offline as never,
      })
      .catch((e) => e);
    expect(codeOf(err)).toBe('OFFLINE_ACTION_NOT_ALLOWED');
    expect(order().status).toBe('active');
    expect(offline.commit).not.toHaveBeenCalled();
  });

  it('an approver at replay: the cancel is approved by them (offline_device_pin)', async () => {
    const { service, order } = setup({ orders: [sentOrder()] });
    const offline = offlineCancel({
      approval: { approverId: 'm-1' },
      approver: { userId: 'm-1', caps: {} },
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled' },
      STAFF,
      { offline: offline as never },
    );
    expect(order().status).toBe('cancelled');
    expect(offline.notes.cancelApprovedBy).toBe('m-1');
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.status_cancelled',
        details: expect.objectContaining({
          approvedBy: 'm-1',
          approval: 'offline_device_pin',
        }),
      }),
    );
  });
});

const completedOrder = (overrides: Row = {}) =>
  posOrder({
    status: 'completed',
    paymentStatus: 'paid',
    balanceDue: 0,
    items: [
      {
        id: 'i-1',
        menuItemId: 'm-1',
        name: 'Thali',
        quantity: 1,
        basePrice: 300,
        totalPrice: 300,
        status: 'served',
      },
    ],
    timestamps: { completedAt: 'x' },
    actualCompletionTime: new Date(Date.now() - 3 * 60_000),
    ...overrides,
  });

describe('recallOrder: guards and the conditional write', () => {
  it('a paid bill with a return stays closed: 409 ORDER_RECALL_NOT_ALLOWED (hasReturns)', async () => {
    const { service, order, db } = setup({
      orders: [completedOrder()],
      salesReturns: [{ id: 'sr-1', businessId: 'r-1', orderId: 'o-1' }],
    });
    const err = await service
      .recallOrder('r-1', 'o-1', 'm-1', {}, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('ORDER_RECALL_NOT_ALLOWED');
    expect(err.getResponse().details).toEqual({
      status: 'completed',
      hasReturns: true,
    });
    expect(order().status).toBe('completed');
    expect(
      db.auditLogs.find((a) => a.action === 'order.recalled'),
    ).toBeUndefined();
  });

  it('a return on another business’s order does not block the recall', async () => {
    const { service, order } = setup({
      orders: [completedOrder()],
      salesReturns: [{ id: 'sr-1', businessId: 'r-2', orderId: 'o-1' }],
    });
    await service.recallOrder('r-1', 'o-1', 'm-1', {}, MANAGER);
    expect(order().status).toBe('ready');
  });

  it('an unpaid closed bill is recalled without looking for returns', async () => {
    const { service, order } = setup({
      orders: [completedOrder({ paymentStatus: 'pending' })],
      salesReturns: [{ id: 'sr-1', businessId: 'r-1', orderId: 'o-1' }],
    });
    await service.recallOrder('r-1', 'o-1', 'm-1', {}, MANAGER);
    expect(order().status).toBe('ready');
  });

  it('409 when the recall write matches no row: no audit row, no event', async () => {
    const { service, order, db, updateMany, events } = setup({
      orders: [completedOrder()],
    });
    updateMany.mockResolvedValueOnce({ count: 0 });
    const err = await service
      .recallOrder('r-1', 'o-1', 'm-1', { reason: 'Wrong bag' }, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.message).toBe(LOST_WRITE);
    expect(order().status).toBe('completed');
    expect(
      db.auditLogs.find((a) => a.action === 'order.recalled'),
    ).toBeUndefined();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('the recall audits source and reason, and `now` defaults to the clock', async () => {
    const { service, order, db } = setup({ orders: [completedOrder()] });
    const res = await service.recallOrder(
      'r-1',
      'o-1',
      'm-1',
      { source: 'orders', reason: 'Wrong bag' },
      MANAGER,
    );
    expect(res.message).toBe('Order recalled');
    expect(order().status).toBe('ready');
    expect(order().actualCompletionTime).toBeNull();
    expect(order().timestamps.recalledAt).toEqual(expect.any(String));
    expect(order().timestamps.completedAt).toBeUndefined();
    expect(db.auditLogs.find((a) => a.action === 'order.recalled')).toEqual(
      expect.objectContaining({
        userId: 'm-1',
        resourceId: 'o-1',
        details: {
          orderNumber: 'ORD-1',
          source: 'orders',
          reason: 'Wrong bag',
        },
      }),
    );
  });
});
