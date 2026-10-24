// QA P2-12: staff may say "ready in N minutes" on accept; the status write
// then stamps estimatedCompletionTime = now + N min (the guest tracker shows
// it). QA P2-10: autoAcceptQrRound accepts a later QR round on its own, as
// `system` (no actor, no staff audit user), and only a waiting table-QR order.
// OrderService on the in-memory money db, as order-qr-antiabuse.spec.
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
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

const STAFF = { role: 'staff', userId: 'u-1' };
const codeOf = (err: any) => err?.getResponse?.()?.code;

const qrOrder = (overrides: Row = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue: 300,
  currency: 'INR',
  tableId: 't-1',
  customerId: null,
  invoiceNumber: null,
  riskFlags: [],
  prepayRequired: false,
  customerInfo: { name: 'Asha', phone: '+919876543210', trackingToken: 'tok' },
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Thali',
      quantity: 1,
      basePrice: 300,
      totalPrice: 300,
      status: 'pending',
    },
  ],
  pricing: { subtotal: 300, taxAmount: 0, discountAmount: 0, total: 300 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-20T10:00:00.000Z' },
  createdAt: new Date('2026-10-20T10:00:00.000Z'),
  auditTrail: [],
  deletedAt: null,
  estimatedCompletionTime: null,
  ...overrides,
});

function setup(orders: Row[] = [qrOrder()]) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders,
    tables: [
      {
        id: 't-1',
        businessId: 'r-1',
        status: 'occupied',
        qrPausedAt: null,
        currentSession: { startedAt: '2026-10-20T09:00:00.000Z' },
      },
    ],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings: {}, enabledFeatures: [] },
    ],
  });
  db.client.table.findFirst = jest.fn(async ({ where }: any) => {
    const t = db.tables.find(
      (x) => x.id === where.id && x.businessId === where.businessId,
    );
    return t ? { updatedAt: new Date(0), ...structuredClone(t) } : null;
  });
  db.client.business.findUnique = jest.fn(async () => ({ settings: {} }));
  const updateMany = jest.spyOn(db.client.order, 'updateMany');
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
    { emit: jest.fn() } as never,
    {} as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id)!;
  /** The data of the conditional status write that moved the order to active. */
  const statusWrite = () =>
    updateMany.mock.calls
      .map(([args]: any) => args)
      .find((a: any) => a.data?.status === 'active')?.data;
  return { db, service, order, statusWrite };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('QA P2-12: accept with "ready in N minutes"', () => {
  it('estimatedMinutes 20 stamps estimatedCompletionTime = now + 20 min in the status write', async () => {
    const now = new Date('2026-10-20T10:05:00.000Z');
    jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
    const { service, order, statusWrite } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', STAFF, 20);
    expect(order().status).toBe('active');
    expect(statusWrite().estimatedCompletionTime).toEqual(
      new Date('2026-10-20T10:25:00.000Z'),
    );
    expect(order().estimatedCompletionTime).toEqual(
      new Date('2026-10-20T10:25:00.000Z'),
    );
  });

  it('without estimatedMinutes no ETA is written', async () => {
    const { service, order, statusWrite } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', STAFF);
    expect(order().status).toBe('active');
    expect(statusWrite()).not.toHaveProperty('estimatedCompletionTime');
    expect(order().estimatedCompletionTime).toBeNull();
  });

  it('the ETA is bounded by the request: 240 min is 4 h ahead, 1 min is 1 min ahead', async () => {
    for (const minutes of [1, 240]) {
      const now = new Date('2026-10-20T10:00:00.000Z');
      jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });
      const { service, order } = setup();
      await service.acceptQrOrder('r-1', 'o-1', 'u-1', STAFF, minutes);
      expect(order().estimatedCompletionTime.getTime() - now.getTime()).toBe(
        minutes * 60_000,
      );
      jest.useRealTimers();
    }
  });

  it('a refused accept (ACCOUNTANT) writes no ETA', async () => {
    const { service, order, statusWrite } = setup();
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', { role: 'accountant' }, 15)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(statusWrite()).toBeUndefined();
    expect(order().estimatedCompletionTime).toBeNull();
  });

  it('accepting an already-accepted order with an ETA: 409, the ETA is not overwritten', async () => {
    const eta = new Date('2026-10-20T10:30:00.000Z');
    const { service, order } = setup([
      qrOrder({ status: 'active', estimatedCompletionTime: eta }),
    ]);
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', STAFF, 5)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(order().estimatedCompletionTime).toEqual(eta);
  });
});

/** The party's first round, which staff accepted (in the current session). */
const acceptedRound = () =>
  qrOrder({
    id: 'o-0',
    orderNumber: 'ORD-0',
    status: 'active',
    createdAt: new Date('2026-10-20T09:30:00.000Z'),
  });

describe('QA P2-10: autoAcceptQrRound', () => {
  it('accepts a waiting table-QR order with no actor: active, performed by system, no staff user on the audit', async () => {
    const { service, order, db, statusWrite } = setup([
      acceptedRound(),
      qrOrder(),
    ]);
    const res = await service.autoAcceptQrRound('r-1', 'o-1');
    expect(order().status).toBe('active');
    expect((res as any).order.status).toBe('active');
    expect(order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.status_active',
        performedBy: 'system',
      }),
    );
    const audit = db.auditLogs.find((a) => a.action === 'order.active');
    expect(audit).toBeDefined();
    expect(audit!.userId).toBeNull();
    expect(audit!.resourceId).toBe('o-1');
    // No staff accepted it: no acceptedById, and the literal 'system' never
    // lands in a user-id column.
    expect(statusWrite()).not.toHaveProperty('acceptedById');
    expect(JSON.stringify(db.auditLogs)).not.toMatch(/"userId":"system"/);
  });

  it('no ETA is written on an auto-accept', async () => {
    const { service, statusWrite } = setup([acceptedRound(), qrOrder()]);
    await service.autoAcceptQrRound('r-1', 'o-1');
    expect(statusWrite()).not.toHaveProperty('estimatedCompletionTime');
  });

  it('re-checks the accepted party under the order and table locks', async () => {
    const { service, db } = setup([acceptedRound(), qrOrder()]);
    await service.autoAcceptQrRound('r-1', 'o-1');
    const orderLock = db.lockLog.indexOf('orders');
    expect(orderLock).toBeGreaterThanOrEqual(0);
    expect(db.lockLog.indexOf('tables')).toBeGreaterThan(orderLock);
  });

  it.each([
    [
      "the party's bill closed meanwhile (no accepted order left)",
      (db: FakeMoneyDb) => {
        db.orders.find((o) => o.id === 'o-0')!.status = 'completed';
      },
    ],
    [
      'a new session started meanwhile (the accepted order is the old party’s)',
      (db: FakeMoneyDb) => {
        db.tables[0].currentSession = {
          startedAt: '2026-10-20T09:45:00.000Z',
        };
      },
    ],
    [
      'the table has no session start',
      (db: FakeMoneyDb) => {
        db.tables[0].currentSession = null;
      },
    ],
  ])(
    'when %s it is refused and keeps waiting for staff',
    async (_label, change) => {
      const { service, order, db } = setup([acceptedRound(), qrOrder()]);
      change(db);
      const err = await service.autoAcceptQrRound('r-1', 'o-1').catch((e) => e);
      expect(err.getStatus()).toBe(409);
      expect(order().status).toBe('pending_approval');
      expect(order().auditTrail).toEqual([]);
    },
  );

  it.each([
    [
      'an online order waiting for a manager',
      { orderSource: 'online', orderType: 'takeaway', tableId: null },
    ],
    ['a POS order', { orderSource: 'pos' }],
  ])(
    'refuses %s: 409 ORDER_ALREADY_DECIDED, still waiting',
    async (_label, overrides) => {
      const { service, order } = setup([qrOrder(overrides)]);
      const err = await service.autoAcceptQrRound('r-1', 'o-1').catch((e) => e);
      expect(err.getStatus()).toBe(409);
      expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
      expect(order().status).toBe('pending_approval');
    },
  );

  it.each(['active', 'cancelled', 'preparing'])(
    'refuses a QR order already %s: 409 ORDER_ALREADY_DECIDED, nothing changes',
    async (status) => {
      const { service, order } = setup([qrOrder({ status })]);
      const before = structuredClone(order().auditTrail);
      const err = await service.autoAcceptQrRound('r-1', 'o-1').catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
      expect(order().status).toBe(status);
      expect(order().auditTrail).toEqual(before);
    },
  );

  it("another business's order is not found", async () => {
    const { service, order } = setup();
    await expect(service.autoAcceptQrRound('r-2', 'o-1')).rejects.toThrow(
      'Order not found',
    );
    expect(order().status).toBe('pending_approval');
  });

  it('the autoAccept bypass is not reachable through the staff routes: no actor still refuses a staff accept', async () => {
    const { service, order } = setup();
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', undefined)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(order().status).toBe('pending_approval');
  });
});
