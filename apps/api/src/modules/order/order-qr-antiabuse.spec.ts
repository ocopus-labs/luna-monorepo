// QR anti-abuse on the staff side, OrderService on the in-memory money db:
// BE-QR-01 payment never gates an accept; BE-QR-04 STAFF+ decide QR dine-in
// orders, MANAGER+ online ones, never ACCOUNTANT; BE-OO-29
// reject as spam blocks the device and phone (hashed) and pauses the table on
// the third spam reject within an hour; BE-OO-26 the KOT carries the PIN.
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
import { Prisma } from '@prisma/client';
import { emitTableUpdated } from 'src/lib/events';
import { qrAbuseHash, qrPhoneHash } from 'src/lib/qr-abuse';
import { OrderService } from './order.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MANAGER = { role: 'manager' };
const STAFF = { role: 'staff' };
const DEVICE_HASH = qrAbuseHash('device', 'device-aaaaaaaaaaaaaaaa');

const qrOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue: 900,
  currency: 'INR',
  tableId: 't-1',
  customerId: null,
  invoiceNumber: null,
  qrDeviceHash: DEVICE_HASH,
  riskFlags: ['newDevice'],
  prepayRequired: false,
  customerInfo: { name: 'Asha', phone: '+919876543210', trackingToken: 'tok' },
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Thali',
      quantity: 1,
      basePrice: 900,
      totalPrice: 900,
      status: 'pending',
    },
  ],
  pricing: { subtotal: 900, taxAmount: 0, discountAmount: 0, total: 900 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-07T10:00:00.000Z' },
  // Placed after the table's session started (09:00): this party's order.
  createdAt: new Date('2026-10-07T10:00:00.000Z'),
  auditTrail: [],
  deletedAt: null,
  ...overrides,
});

function setup(
  orders: any[],
  settings: Record<string, unknown> = {},
  payments: any[] = [],
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders,
    payments,
    tables: [
      {
        id: 't-1',
        businessId: 'r-1',
        status: 'occupied',
        qrPausedAt: null,
        currentSession: {
          startedAt: '2026-10-07T09:00:00.000Z',
          qrPin: '4821',
        },
      },
    ],
    restaurants: [
      { id: 'r-1', currency: 'INR', settings, enabledFeatures: [] },
    ],
  });
  const blocks: any[] = [];
  db.client.qrBlock = {
    upsert: jest.fn(async ({ where, create, update }: any) => {
      const k = where.businessId_kind_valueHash;
      const row = blocks.find(
        (b) =>
          b.businessId === k.businessId &&
          b.kind === k.kind &&
          b.valueHash === k.valueHash,
      );
      if (row) Object.assign(row, update);
      else blocks.push({ ...create });
      return row ?? create;
    }),
  };
  db.client.table.findFirst = jest.fn(async ({ where }: any) => {
    const t = db.tables.find(
      (x) => x.id === where.id && x.businessId === where.businessId,
    );
    return t ? { updatedAt: new Date(0), ...structuredClone(t) } : null;
  });
  db.client.business.findUnique = jest.fn(async () => ({ settings }));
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
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return { db, service, order, blocks };
}

const codeOf = (err: any) => err?.getResponse?.()?.code;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  (emitTableUpdated as jest.Mock).mockClear();
});
afterEach(() => jest.restoreAllMocks());

describe('BE-QR-01: payment never gates accepting a QR order (BE-OO-30 removed)', () => {
  it('a ₹10,000 QR order is accepted unpaid: no PREPAYMENT_PENDING', async () => {
    const { service, order } = setup([
      qrOrder({
        balanceDue: 10000,
        pricing: {
          subtotal: 10000,
          taxAmount: 0,
          discountAmount: 0,
          total: 10000,
        },
      }),
    ]);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
    expect(order().paymentStatus).toBe('pending');
  });

  it('a legacy row still stamped prepayRequired is accepted unpaid, by STAFF too', async () => {
    for (const actor of [MANAGER, STAFF]) {
      const { service, order } = setup([qrOrder({ prepayRequired: true })]);
      await service.acceptQrOrder('r-1', 'o-1', 'u-1', actor);
      expect(order().status).toBe('active');
    }
  });

  it('every not-fully-paid state is accepted, through accept and PATCH …/status alike', async () => {
    for (const paymentStatus of [
      'pending',
      'partial',
      'partially_refunded',
      'refunded',
    ]) {
      const viaAccept = setup([
        qrOrder({ prepayRequired: true, paymentStatus }),
      ]);
      await viaAccept.service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
      expect(viaAccept.order().status).toBe('active');

      const viaStatus = setup([
        qrOrder({ prepayRequired: true, paymentStatus }),
      ]);
      await viaStatus.service.updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'active' } as never,
        STAFF,
      );
      expect(viaStatus.order().status).toBe('active');
    }
  });

  it('it can still be rejected unpaid', async () => {
    const { service, order } = setup([qrOrder({ prepayRequired: true })]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Out of stock', STAFF);
    expect(order().status).toBe('cancelled');
  });
});

describe('BE-QR-04: who decides a QR dine-in order', () => {
  it('STAFF accepts and rejects (incl. spam) a table-QR order', async () => {
    const accepted = setup([qrOrder()]);
    await accepted.service.acceptQrOrder('r-1', 'o-1', 'u-1', STAFF);
    expect(accepted.order().status).toBe('active');

    const rejected = setup([qrOrder()]);
    await rejected.service.rejectQrOrder('r-1', 'o-1', 'u-1', 'spam', STAFF);
    expect(rejected.order().status).toBe('cancelled');
    expect(rejected.order().timestamps.rejectedAsSpam).toBe(true);
    expect(rejected.blocks.map((b) => b.kind).sort()).toEqual([
      'device',
      'phone',
    ]);
  });

  it('ACCOUNTANT, a missing role and an unknown role are refused: 403, nothing changes', async () => {
    for (const actor of [
      { role: 'accountant' },
      undefined,
      { role: 'viewer' },
    ]) {
      const { service, order } = setup([qrOrder()]);
      const accept = await service
        .acceptQrOrder('r-1', 'o-1', 'u-1', actor as never)
        .catch((e) => e);
      expect(accept.getStatus()).toBe(403);
      expect(codeOf(accept)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
      const reject = await service
        .rejectQrOrder('r-1', 'o-1', 'u-1', 'spam', actor as never)
        .catch((e) => e);
      expect(codeOf(reject)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
      expect(order().status).toBe('pending_approval');
    }
  });

  it('an online order still needs a manager: STAFF gets 403', async () => {
    for (const orderType of ['takeaway', 'delivery']) {
      const { service, order } = setup([
        qrOrder({ orderSource: 'online', orderType, tableId: null }),
      ]);
      const err = await service
        .acceptQrOrder('r-1', 'o-1', 'u-1', STAFF)
        .catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
      const rej = await service
        .rejectQrOrder('r-1', 'o-1', 'u-1', 'No', STAFF)
        .catch((e) => e);
      expect(codeOf(rej)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
      expect(order().status).toBe('pending_approval');
      await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
      expect(order().status).toBe('active');
    }
  });
});

describe('BE-OO-29: reject as spam', () => {
  it('a plain reject marks rejectedAt but blocks nothing', async () => {
    const { service, order, blocks } = setup([qrOrder()]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Kitchen closed', MANAGER);
    expect(order().timestamps.rejectedAt).toEqual(expect.any(String));
    expect(order().timestamps.rejectedAsSpam).toBeUndefined();
    expect(blocks).toHaveLength(0);
  });

  it('blocks the device hash and the phone hash for 30 days, never the raw values', async () => {
    const { service, order, blocks } = setup([qrOrder()]);
    const before = Date.now();
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'spam', MANAGER);
    expect(order().status).toBe('cancelled');
    expect(order().timestamps.rejectedAsSpam).toBe(true);
    expect(blocks.map((b) => b.kind).sort()).toEqual(['device', 'phone']);
    const device = blocks.find((b) => b.kind === 'device');
    const phone = blocks.find((b) => b.kind === 'phone');
    expect(device.valueHash).toBe(DEVICE_HASH);
    expect(phone.valueHash).toBe(qrPhoneHash('+919876543210'));
    expect(JSON.stringify(blocks)).not.toContain('9876543210');
    expect(device.businessId).toBe('r-1');
    const days = (device.expiresAt.getTime() - before) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('the third spam reject on one table within an hour pauses QR ordering there', async () => {
    const recent = new Date(Date.now() - 10 * 60 * 1000);
    const earlierSpam = (id: string) =>
      qrOrder({
        id,
        status: 'cancelled',
        updatedAt: recent,
        timestamps: { rejectedAt: recent.toISOString(), rejectedAsSpam: true },
      });
    const { service, db } = setup([
      earlierSpam('o-a'),
      earlierSpam('o-b'),
      qrOrder({ id: 'o-1' }),
    ]);
    const res = await service.rejectQrOrder(
      'r-1',
      'o-1',
      'u-1',
      'spam',
      MANAGER,
    );
    expect((res as any).tableQrPaused).toBe(true);
    expect(db.tables[0].qrPausedAt).toBeInstanceOf(Date);
    expect(db.auditLogs.map((a) => a.action)).toContain('table.qr_paused');
    expect(emitTableUpdated).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      expect.any(String),
      'qr',
    );
  });

  it('two spam rejects, or spam rejects older than an hour, do not pause', async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const { service, db } = setup([
      qrOrder({
        id: 'o-old',
        status: 'cancelled',
        updatedAt: old,
        timestamps: { rejectedAt: old.toISOString(), rejectedAsSpam: true },
      }),
      qrOrder({
        id: 'o-recent',
        status: 'cancelled',
        updatedAt: new Date(),
        timestamps: {
          rejectedAt: new Date().toISOString(),
          rejectedAsSpam: true,
        },
      }),
      qrOrder({ id: 'o-1' }),
    ]);
    const res = await service.rejectQrOrder(
      'r-1',
      'o-1',
      'u-1',
      'Spam ',
      MANAGER,
    );
    expect((res as any).tableQrPaused).toBeUndefined();
    expect(db.tables[0].qrPausedAt).toBeNull();
  });
});

describe('BE-OO-26: the KOT carries the table PIN when PINs are on', () => {
  it('prints the session PIN on a dine-in KOT', async () => {
    const { service } = setup([qrOrder({ status: 'active' })], {
      ordering: { qrTablePin: true },
    });
    const { kot } = await service.printKot('r-1', 'o-1', 'u-1');
    expect(kot).toMatchObject({ tableQrPin: '4821' });
  });

  it('no PIN on the KOT when the setting is off', async () => {
    const { service } = setup([qrOrder({ status: 'active' })]);
    const { kot } = await service.printKot('r-1', 'o-1', 'u-1');
    expect(kot).not.toHaveProperty('tableQrPin');
  });
});

const SESSION = { startedAt: '2026-10-07T09:00:00.000Z', qrPin: '4821' };

describe('BE-OO-25 (review B1): a cancelled QR order leaves the host-seated table alone', () => {
  const stillSeated = (db: FakeMoneyDb) =>
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: SESSION,
    });

  it('a plain reject of the only order on the table', async () => {
    const { service, db } = setup([qrOrder()]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'No', MANAGER);
    stillSeated(db);
  });

  it('a spam reject', async () => {
    const { service, db } = setup([qrOrder()]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'spam', MANAGER);
    stillSeated(db);
  });

  it('the customer cancelling from the tracker', async () => {
    const { service, db, order } = setup([qrOrder()]);
    await service.cancelByCustomer('r-1', 'o-1');
    expect(order().status).toBe('cancelled');
    stillSeated(db);
  });

  it('a completed QR order still closes the table (the bill is done)', async () => {
    const { service, db } = setup(
      [qrOrder({ status: 'serving', paymentStatus: 'paid', balanceDue: 0 })],
      {},
      [
        {
          id: 'p-1',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 900,
          method: 'cash',
          status: 'completed',
        },
      ],
    );
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(db.tables[0].status).toBe('available');
  });
});

describe('BE-OO-29: spam reject is a QR measure', () => {
  it('an online order rejected as spam blocks nothing', async () => {
    const { service, blocks } = setup([
      qrOrder({ orderSource: 'online', orderType: 'takeaway', tableId: null }),
    ]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'spam', MANAGER);
    expect(blocks).toHaveLength(0);
  });
});

describe('BE-OO-25 (2026-10-11): accepting a QR order seats its table', () => {
  const freeTable = (db: FakeMoneyDb, extra: Record<string, unknown> = {}) => {
    Object.assign(db.tables[0], {
      status: 'available',
      currentSession: null,
      ...extra,
    });
  };

  it('an unseated table becomes occupied with a session naming the order, in the accept', async () => {
    const { service, db, order } = setup([
      qrOrder({ riskFlags: ['tableNotSeated'] }),
    ]);
    freeTable(db);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      orderId: 'o-1',
      orderNumber: 'ORD-1',
      staffId: 'u-1',
      startedAt: expect.any(String),
      qrPin: expect.stringMatching(/^\d{4}$/),
    });
    expect(emitTableUpdated).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      'occupied',
      'session_started',
    );
  });

  it('a table staff seated without an order keeps its session; the order is attached to it', async () => {
    const { service, db } = setup([qrOrder()]);
    const before = structuredClone(db.tables[0].currentSession);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toEqual({
      ...before,
      orderId: 'o-1',
      orderNumber: 'ORD-1',
    });
    expect(emitTableUpdated).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      'occupied',
      'order_attached',
    );
  });

  it('a table already running another order is left as it is', async () => {
    const { service, db } = setup([qrOrder()]);
    const session = {
      startedAt: '2026-10-07T09:00:00.000Z',
      qrPin: '4821',
      orderId: 'o-pos',
      orderNumber: 'ORD-POS',
    };
    db.tables[0].currentSession = session;
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(db.tables[0].currentSession).toEqual(session);
    expect(emitTableUpdated).not.toHaveBeenCalled();
  });

  it('a table out of service is left alone; the order is still accepted', async () => {
    const { service, db, order } = setup([qrOrder()]);
    freeTable(db, { status: 'out_of_service' });
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
    expect(db.tables[0].status).toBe('out_of_service');
    expect(db.tables[0].currentSession).toBeNull();
  });

  it('a reject does not seat it', async () => {
    const { service, db } = setup([qrOrder()]);
    freeTable(db);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Kitchen closed', MANAGER);
    expect(db.tables[0].status).toBe('available');
  });

  it('a STAFF accept seats the table too (#135 kept)', async () => {
    const { service, db, order } = setup([qrOrder({ prepayRequired: true })]);
    freeTable(db);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', STAFF);
    expect(order().status).toBe('active');
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      orderId: 'o-1',
      qrSeated: true,
    });
  });

  it('a refused accept (ACCOUNTANT) seats nothing', async () => {
    const { service, db } = setup([qrOrder()]);
    freeTable(db);
    await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', { role: 'accountant' })
      .catch(() => null);
    expect(db.tables[0].status).toBe('available');
  });
});

describe('BE-OO-25 (2026-10-11): a table an accept seated, and what frees it', () => {
  const freeTable = (db: FakeMoneyDb, extra: Record<string, unknown> = {}) => {
    Object.assign(db.tables[0], {
      status: 'available',
      currentSession: null,
      ...extra,
    });
  };

  it('the session it starts is marked qrSeated, named after the manager, and audited', async () => {
    const { service, db } = setup([qrOrder()]);
    freeTable(db);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', {
      ...MANAGER,
      name: 'Meera',
    });
    expect(db.tables[0].currentSession).toMatchObject({
      qrSeated: true,
      source: 'order',
      staffName: 'Meera',
    });
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        action: 'START_SESSION',
        resource: 'table',
        resourceId: 't-1',
        details: expect.objectContaining({
          orderId: 'o-1',
          outcome: 'started',
          trigger: 'order_accepted',
        }),
      }),
    );
  });

  it('cancelling the order its accept seated frees the table', async () => {
    const { service, db, order } = setup([qrOrder()]);
    freeTable(db);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    (emitTableUpdated as jest.Mock).mockClear();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled', reason: 'Left' } as never,
      MANAGER,
    );
    expect(order().status).toBe('cancelled');
    expect(db.tables[0].status).toBe('available');
    expect(db.tables[0].currentSession).toBe(Prisma.DbNull);
    expect(emitTableUpdated).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      'available',
      'session_ended',
    );
  });

  it('cancelling a QR order on a table the host seated keeps it seated, as before', async () => {
    const { service, db } = setup([qrOrder()]);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    // The host's session (no qrSeated mark) got the order attached.
    expect(db.tables[0].currentSession.qrSeated).toBeUndefined();
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled', reason: 'Wrong table' } as never,
      MANAGER,
    );
    expect(db.tables[0].status).toBe('occupied');
  });

  it('a failure later in the accept rolls the seat back and emits nothing', async () => {
    const { service, db, order } = setup([qrOrder()]);
    freeTable(db);
    jest
      .spyOn(service as any, 'reconcileStock')
      .mockRejectedValueOnce(new Error('stock down'));
    await expect(
      service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER),
    ).rejects.toThrow('stock down');
    expect(order().status).toBe('pending_approval');
    expect(db.tables[0].status).toBe('available');
    expect(db.tables[0].currentSession).toBeNull();
    expect(emitTableUpdated).not.toHaveBeenCalled();
  });

  it('a reserved table: the booking is seated after commit; if that fails the accept still stands', async () => {
    const { service, db, order } = setup([qrOrder()]);
    freeTable(db, { status: 'reserved' });
    const seatReservationForTable = jest
      .fn()
      .mockRejectedValue(new Error('no booking'));
    (service as any).tableService = { seatReservationForTable };
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
    expect(db.tables[0].status).toBe('occupied');
    expect(seatReservationForTable).toHaveBeenCalledTimes(1);
    expect(seatReservationForTable).toHaveBeenCalledWith('r-1', 't-1');
  });

  it('a takeaway order waiting for approval seats nothing', async () => {
    const { service, db } = setup([
      qrOrder({ orderType: 'takeaway', orderSource: 'online' }),
    ]);
    freeTable(db);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(db.tables[0].status).toBe('available');
  });
});
