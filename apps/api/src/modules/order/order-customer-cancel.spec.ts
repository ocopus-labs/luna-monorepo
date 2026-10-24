// OrderService.cancelByCustomer on the in-memory money db (same harness as
// order-approval.spec): the tracker cancel of an unpaid order waiting for the
// restaurant (Q3, CUS-13c). Server-side rules, under the order lock.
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

const MANAGER = { role: 'manager' };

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
  seed: {
    orders?: any[];
    payments?: any[];
    tables?: any[];
    prepTime?: number;
  } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    tables: seed.tables ?? [],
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

const SELF_REPORT = {
  id: 'p-self',
  businessId: 'r-1',
  orderId: 'o-1',
  amount: 100,
  method: 'upi',
  status: 'pending',
  idempotencyKey: 'self-report:o-1',
  deletedAt: null,
};

describe('Q3 / CUS-13c: the customer cancels an unpaid order', () => {
  it('cancels a pending_approval order with nothing paid, audited as the customer', async () => {
    const { service, order, events } = setup();
    await service.cancelByCustomer('r-1', 'o-1');
    expect(order().status).toBe('cancelled');
    expect(order().timestamps).toMatchObject({ cancelledBy: 'customer' });
    expect(order().items[0].status).toBe('cancelled');
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.status_cancelled',
      performedBy: 'customer',
    });
    // Same event the staff cancel emits: the coupon, delivery and
    // notification listeners run on it.
    expect(events.emit).toHaveBeenCalledWith(
      'order.status_changed',
      expect.anything(),
    );
  });

  it('a cancel marks the sales rollup in its transaction (BE-ANA-10)', async () => {
    const { service, db } = setup();
    await service.cancelByCustomer('r-1', 'o-1');
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', 'o-1']),
    );
  });

  it('refuses once the restaurant accepted it: 409 ORDER_NOT_CANCELLABLE', async () => {
    const { service, order } = setup();
    await service.acceptQrOrder('r-1', 'o-1', 'u-1', MANAGER);
    const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(order().status).toBe('active');
  });

  it('refuses a paid or partly paid order', async () => {
    for (const paymentStatus of ['paid', 'partial']) {
      const { service, order } = setup({
        orders: [seedOrder({ paymentStatus })],
      });
      const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
      expect(order().status).toBe('pending_approval');
    }
  });

  it('refuses while a self-report is waiting for staff', async () => {
    const { service, order } = setup({ payments: [SELF_REPORT] });
    const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(order().status).toBe('pending_approval');
  });

  it('refuses while a rejection refund is in flight', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          timestamps: {
            placedAt: '2026-10-01T00:00:00.000Z',
            rejectingAt: '2026-10-01T00:05:00.000Z',
          },
        }),
      ],
    });
    const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(order().status).toBe('pending_approval');
  });

  it('a second cancel says it is already cancelled', async () => {
    const { service } = setup();
    await service.cancelByCustomer('r-1', 'o-1');
    const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(err.getResponse().message).toMatch(/already cancelled/);
  });

  it('BE-OO-06: the sweep expires an untouched unpaid order, audited as system', async () => {
    const old = new Date('2026-10-07T10:00:00Z');
    const { service, order } = setup({
      orders: [seedOrder({ updatedAt: old })],
    });
    await service.expireUnpaidOrder(
      'r-1',
      'o-1',
      new Date('2026-10-07T10:30:00Z'),
    );
    expect(order().status).toBe('cancelled');
    expect(order().timestamps).toMatchObject({ cancelledBy: 'system' });
    expect(order().timestamps.expiredAt).toBeDefined();
    expect(order().auditTrail.at(-1)).toMatchObject({ performedBy: 'system' });
  });

  it('BE-OO-06: an order touched since the cutoff (a payment started) is not expired', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ updatedAt: new Date('2026-10-07T10:31:00Z') })],
    });
    const err = await service
      .expireUnpaidOrder('r-1', 'o-1', new Date('2026-10-07T10:30:00Z'))
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
    expect(order().status).toBe('pending_approval');
  });

  it('BE-OO-06: an open gateway attempt keeps the order alive', async () => {
    for (const state of ['created', 'armed']) {
      const harness = setup({
        orders: [seedOrder({ updatedAt: new Date('2026-10-07T10:00:00Z') })],
      });
      harness.db.gatewayAttempts.push({
        id: 'ga-1',
        businessId: 'r-1',
        orderId: 'o-1',
        gateway: 'razorpay',
        reference: 'order_rzp',
        amount: 100,
        state,
      });
      const err = await harness.service
        .expireUnpaidOrder('r-1', 'o-1', new Date('2026-10-07T10:30:00Z'))
        .catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
      expect(harness.order().status).toBe('pending_approval');
    }
  });

  it('BE-OO-06: an accepted or paid order is never expired', async () => {
    const old = new Date('2026-10-07T10:00:00Z');
    for (const overrides of [
      { status: 'active' },
      { paymentStatus: 'paid' },
      { paymentStatus: 'partial' },
    ]) {
      const { service, order } = setup({
        orders: [seedOrder({ updatedAt: old, ...overrides })],
      });
      const err = await service
        .expireUnpaidOrder('r-1', 'o-1', new Date('2026-10-07T10:30:00Z'))
        .catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
      expect(order().status).toBe(overrides.status ?? 'pending_approval');
    }
  });

  it('B1: refuses while a Stripe or Dodo payment the customer started may still capture', async () => {
    for (const via of ['stripe', 'dodo']) {
      const { service, order } = setup({
        orders: [
          seedOrder({
            timestamps: {
              placedAt: '2026-10-01T00:00:00.000Z',
              paymentStartedAt: new Date().toISOString(),
              paymentStartedVia: via,
            },
          }),
        ],
      });
      const err = await service.cancelByCustomer('r-1', 'o-1').catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_NOT_CANCELLABLE');
      expect(order().status).toBe('pending_approval');
    }
  });

  it('B1: a payment started over 30 minutes ago no longer blocks the cancel', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          timestamps: {
            placedAt: '2026-10-01T00:00:00.000Z',
            paymentStartedAt: new Date(Date.now() - 31 * 60_000).toISOString(),
            paymentStartedVia: 'stripe',
          },
        }),
      ],
    });
    await service.cancelByCustomer('r-1', 'o-1');
    expect(order().status).toBe('cancelled');
  });

  it('B2: cancelling a second-round QR order leaves the table to the open first order', async () => {
    const session = { orderId: 'o-0', currentTotal: 300 };
    const { service, order, db } = setup({
      orders: [
        seedOrder({ id: 'o-0', status: 'active', tableId: 't-4' }),
        seedOrder({ tableId: 't-4' }),
      ],
      tables: [
        {
          id: 't-4',
          businessId: 'r-1',
          status: 'occupied',
          currentSession: session,
        },
      ],
    });
    await service.cancelByCustomer('r-1', 'o-1');
    expect(order().status).toBe('cancelled');
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: session,
    });
  });

  it('B2: cancelling the only open order on a table frees it', async () => {
    const { service, db } = setup({
      orders: [seedOrder({ tableId: 't-4' })],
      tables: [
        {
          id: 't-4',
          businessId: 'r-1',
          status: 'occupied',
          currentSession: { orderId: 'o-1' },
        },
      ],
    });
    await service.cancelByCustomer('r-1', 'o-1');
    expect(db.tables[0].status).toBe('available');
  });

  it('only touches the order in its own business', async () => {
    const { service, order } = setup();
    const err = await service.cancelByCustomer('r-2', 'o-1').catch((e) => e);
    expect(err.getStatus()).toBe(404);
    expect(order().status).toBe('pending_approval');
  });
});
