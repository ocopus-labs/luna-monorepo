// QR anti-abuse on the staff side, OrderService on the in-memory money db:
// BE-OO-30 accept refused until a prepay-required order is paid; BE-OO-29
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
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { Logger } from '@nestjs/common';
import { emitTableUpdated } from 'src/lib/events';
import { qrAbuseHash, qrPhoneHash } from 'src/lib/qr-abuse';
import { OrderService } from './order.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const MANAGER = { role: 'manager' };
const DEVICE_HASH = qrAbuseHash('device', 'device-aaaaaaaaaaaaaaaa');

const qrOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  restaurantId: 'r-1',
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
  auditTrail: [],
  deletedAt: null,
  ...overrides,
});

function setup(orders: any[], settings: Record<string, unknown> = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders,
    payments: [],
    tables: [
      {
        id: 't-1',
        restaurantId: 'r-1',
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
      const k = where.restaurantId_kind_valueHash;
      const row = blocks.find(
        (b) =>
          b.restaurantId === k.restaurantId &&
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
      (x) => x.id === where.id && x.restaurantId === where.restaurantId,
    );
    return t ? { updatedAt: new Date(0), ...structuredClone(t) } : null;
  });
  db.client.restaurant.findUnique = jest.fn(async () => ({ settings }));
  const service = new OrderService(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    { checkOrderLimit: jest.fn() } as never,
    {} as never,
    {} as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    { deductForOrder: jest.fn() } as never,
    { getMenu: jest.fn().mockResolvedValue({ items: [] }) } as never,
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

describe('BE-OO-30: a prepay-required QR order is accepted only once paid', () => {
  it('accept is refused with 409 PREPAYMENT_PENDING while unpaid; nothing changes', async () => {
    const { service, order } = setup([qrOrder({ prepayRequired: true })]);
    const err = await service
      .acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('PREPAYMENT_PENDING');
    expect(order().status).toBe('pending_approval');
  });

  it('PATCH …/status to active is refused the same way (no side door)', async () => {
    const { service } = setup([
      qrOrder({ prepayRequired: true, paymentStatus: 'partial' }),
    ]);
    const err = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'active' } as never,
        MANAGER,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('PREPAYMENT_PENDING');
  });

  it('once paid, it is accepted', async () => {
    const { service, order } = setup([
      qrOrder({ prepayRequired: true, paymentStatus: 'paid', balanceDue: 0 }),
    ]);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
  });

  it('an order without the flag is accepted unpaid, as before', async () => {
    const { service, order } = setup([qrOrder()]);
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    expect(order().status).toBe('active');
  });

  it('it can still be rejected unpaid', async () => {
    const { service, order } = setup([qrOrder({ prepayRequired: true })]);
    await service.rejectQrOrder('r-1', 'o-1', 'u-1', 'Out of stock', MANAGER);
    expect(order().status).toBe('cancelled');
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
    expect(device.restaurantId).toBe('r-1');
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
