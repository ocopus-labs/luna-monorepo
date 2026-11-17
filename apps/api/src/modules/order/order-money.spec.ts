// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// OrderService + PaymentService on the in-memory money db. Sibling services
// and barrels are stubbed; the lock, transactions and payment state are real.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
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
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/payment/razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {
    constructor(
      public businessId: string,
      public orderId: string,
      public previousStatus: string,
      public newStatus: string,
      public order: unknown,
    ) {}
  },
}));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OrderService } from './order.service';
import { emitTableUpdated } from 'src/lib/events';
import { PaymentService } from 'src/modules/payment/payment.service';
import {
  createFakeMoneyDb,
  netHeld,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import {
  isCatalogRead,
  scopedBusinessId,
  staleCatalogRow,
} from '../../../test/helpers/fake-catalog-raw';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';

/**
 * Item #5 (balance writers under the lock, derived from payments), item #4
 * (discount clamp + role cap, server-side tax/service charge) and item #6
 * (item status table, paid-order edits, split, cross-tenant ids, idempotent
 * completion, cancel/delete of settled orders), asserted on resulting state.
 */

const MANAGER = { role: 'manager' };
const STAFF = { role: 'staff' };

const item = (id: string, totalPrice = 50, status = 'pending') => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  status,
});

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 100,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  items: [item('i-1'), item('i-2')],
  pricing: {
    subtotal: 100,
    taxRate: 0,
    taxAmount: 0,
    discountAmount: 0,
    serviceCharge: 0,
    total: 100,
  },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  auditTrail: [],
  ...overrides,
});

const paidCash = (amount = 100, extra: Record<string, unknown> = {}) => ({
  id: `p-${amount}-${Math.random().toString(36).slice(2, 5)}`,
  businessId: 'r-1',
  orderId: 'o-1',
  amount,
  method: 'cash',
  status: 'completed',
  ...extra,
});

const FREE_SPLIT_TABLE = {
  id: 't-9',
  businessId: 'r-1',
  tableNumber: 'T9',
  status: 'available',
  currentSession: null,
};

function setup(
  seed: {
    orders?: any[];
    payments?: any[];
    tables?: any[];
    reservations?: any[];
    /** The business type (ORD-3 counter gating); absent = a food business. */
    businessType?: string;
  } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    // CH-FX2: a split reads its target table in its transaction; `t-9` is
    // the free table the split specs move lines to.
    tables: [...(seed.tables ?? []), FREE_SPLIT_TABLE],
    reservations: seed.reservations ?? [],
    restaurants: [
      {
        id: 'r-1',
        currency: 'INR',
        settings: { taxRate: '5', serviceCharge: 10 },
        enabledFeatures: ['tables'],
        ...(seed.businessType && { type: seed.businessType }),
      },
    ],
  });
  // Bits of the Prisma surface the order paths use beyond the money tables.
  const created: any[] = [];
  db.client.order.create = ({ data }: any) => {
    const row = {
      id: `o-new-${created.length + 1}`,
      createdAt: new Date(),
      deletedAt: null,
      ...data,
    };
    created.push(row);
    db.orders.push(row);
    return Promise.resolve(row);
  };
  db.client.table.findFirst = ({ where }: any) =>
    Promise.resolve(
      db.tables.find(
        (t) => t.id === where.id && t.businessId === where.businessId,
      ) ?? null,
    );
  db.client.customer = { findFirst: jest.fn().mockResolvedValue(null) };
  db.client.catalogHead = { findFirst: jest.fn().mockResolvedValue(null) };
  db.client.orderItem = { createMany: jest.fn() };
  db.client.outboxEvent = { create: jest.fn() };
  db.client.businessUser = { findMany: jest.fn().mockResolvedValue([]) };
  // Merge/split re-point the moved lines' stock rows (phase A follow-up).
  const stockRepoint = jest.fn().mockResolvedValue({ count: 0 });
  db.client.stockTransaction = { updateMany: stockRepoint };

  const menu = {
    items: [
      {
        id: 'm-1',
        name: 'Item',
        price: 50,
        isAvailable: true,
        categoryId: 'c-1',
        ingredients: [
          { inventoryItemId: 'inv-1', quantityUsed: 1, unit: 'pc' },
        ],
      },
    ],
    categories: [],
    modifierGroups: [],
  };
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const events = { emit: jest.fn() };
  const gateway = {
    emitOrderUpdated: jest.fn(),
    emitItemStatusChanged: jest.fn(),
    emitOrderCreated: jest.fn(),
  };
  const loyalty = {
    awardPointsForOrder: jest.fn(),
    earnOnCompletionTx: jest.fn().mockResolvedValue(undefined),
    releaseRedemptionTx: jest.fn().mockResolvedValue(0),
  };
  const tableService = {
    findByIdOrFail: jest.fn(async (_b: string, id: string) => ({
      id,
      tableNumber: 'T9',
      status: 'available',
    })),
    startSession: jest.fn(),
    endSession: jest.fn(),
    seatReservationForTable: jest.fn().mockResolvedValue(undefined),
  };
  const service = orderServiceWithPacks(
    db.client,
    gateway as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    tableService as never,
    loyalty as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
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
  const payments = new PaymentService(
    db.client,
    {} as never,
    {
      recordTransaction: jest.fn(),
      hasOpenSession: jest.fn().mockResolvedValue(false),
      usesDrawers: jest.fn().mockResolvedValue(false),
    } as never,
  );
  const order = (id = 'o-1') => db.orders.find((o) => o.id === id);
  return {
    db,
    service,
    payments,
    order,
    inventory,
    events,
    loyalty,
    created,
    stockRepoint,
  };
}

const addOne = (service: OrderService, actor?: { role: string }) =>
  service.addItemsToOrder(
    'r-1',
    'o-1',
    'u-1',
    {
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 }],
    } as never,
    actor,
  );

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('round idempotency: POST …/orders/:id/items with a key', () => {
  const round = (
    service: OrderService,
    idempotencyKey: string | undefined,
    quantity = 1,
    orderId = 'o-1',
  ) =>
    service.addItemsToOrder(
      'r-1',
      orderId,
      'u-1',
      {
        items: [{ menuItemId: 'm-1', name: 'Item', quantity, basePrice: 50 }],
        ...(idempotencyKey ? { idempotencyKey } : {}),
      } as never,
      STAFF,
    );
  const linesOf = (db: { orders: any[] }, id = 'o-1') =>
    db.orders.find((o) => o.id === id).items.length;

  it('a retry with the same key replays the order: the round is added once', async () => {
    const { db, service, order } = setup({ orders: [seedOrder()] });
    const first = await round(service, 'round-key-1');
    expect(linesOf(db)).toBe(3);
    expect(first).not.toHaveProperty('idempotentReplay');
    expect(db.orderRounds).toHaveLength(1);
    expect(db.orderRounds[0]).toMatchObject({
      businessId: 'r-1',
      orderId: 'o-1',
      idempotencyKey: 'round-key-1',
      createdBy: 'u-1',
      itemIds: [order().items[2].id],
    });
    const total = order().pricing.total;

    const again = await round(service, 'round-key-1');

    expect(again).toMatchObject({ idempotentReplay: true });
    expect(again.order.id).toBe('o-1');
    expect(linesOf(db)).toBe(3);
    expect(order().pricing.total).toBe(total);
    expect(db.orderRounds).toHaveLength(1);
  });

  it('the replay is answered before pricing: a retry still replays after the item went off the menu', async () => {
    const { db, service } = setup({ orders: [seedOrder()] });
    await round(service, 'round-key-2');
    const svc = service as any;
    svc.menuService.getMenu.mockResolvedValue({ items: [], categories: [] });
    await expect(round(service, 'round-key-2')).resolves.toMatchObject({
      idempotentReplay: true,
    });
    expect(linesOf(db)).toBe(3);
  });

  it('the same key with other lines is a 409 IDEMPOTENCY_KEY_REUSED, and nothing is added', async () => {
    const { db, service } = setup({ orders: [seedOrder()] });
    await round(service, 'round-key-3', 1);
    await expect(round(service, 'round-key-3', 2)).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(linesOf(db)).toBe(3);
  });

  it('the same key on another order is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const { db, service } = setup({
      orders: [seedOrder(), seedOrder({ id: 'o-2', orderNumber: 'ORD-2' })],
    });
    await round(service, 'round-key-4');
    await expect(round(service, 'round-key-4', 1, 'o-2')).rejects.toMatchObject(
      { response: { code: 'IDEMPOTENCY_KEY_REUSED' } },
    );
    expect(linesOf(db, 'o-2')).toBe(2);
  });

  it('a concurrent copy that committed first wins: the loser replays it and adds nothing', async () => {
    const { db, service } = setup({ orders: [seedOrder()] });
    // The other copy of this round commits while we wait for the order
    // lock: its key row and its line are in when we get it.
    db.onLock('orders', () => {
      db.orderRounds.push({
        id: 'round-winner',
        businessId: 'r-1',
        orderId: 'o-1',
        idempotencyKey: 'round-key-5',
        idempotencyHash: requestFingerprint({
          orderId: 'o-1',
          items: [
            { menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 },
          ],
        }),
        itemIds: ['i-winner'],
      });
      const o = db.orders.find((x) => x.id === 'o-1');
      o.items = [...o.items, item('i-winner')];
    });

    const res = await round(service, 'round-key-5');

    expect(res).toMatchObject({ idempotentReplay: true });
    expect(db.orderRounds).toHaveLength(1);
    expect(linesOf(db)).toBe(3);
  });

  it('a refused round (order no longer takes items) leaves the key unused', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ status: 'completed' })],
    });
    await expect(round(service, 'round-key-6')).rejects.toThrow(
      /non-active order/,
    );
    expect(db.orderRounds).toHaveLength(0);
  });

  it('a round without a key (an older client) still works and records no key', async () => {
    const { db, service } = setup({ orders: [seedOrder()] });
    await round(service, undefined);
    await round(service, undefined);
    expect(linesOf(db)).toBe(4);
    expect(db.orderRounds).toHaveLength(0);
  });
});

describe('#5 balance writers: derived from payments under the order lock', () => {
  it('adding items to a paid order (manager) reopens it as partial, and createPayment then accepts the delta', async () => {
    const { db, service, payments, order } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [paidCash(100)],
    });

    const result = await addOne(service, MANAGER);

    expect(db.lockLog).toEqual(['orders']);
    expect(order()).toMatchObject({ paymentStatus: 'partial', balanceDue: 50 });
    expect((result.order.pricing as any).total).toBe(150);
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.items_added',
      details: expect.objectContaining({ afterPayment: true }),
    });

    await payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 50,
      method: 'card',
      idempotencyKey: 'delta',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('removing items from a paid order flags the excess for refund instead of clamping silently', async () => {
    const { db, service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [paidCash(100)],
    });

    const result = await service.removeItemFromOrder(
      'r-1',
      'o-1',
      'u-1',
      'i-2',
      MANAGER,
    );

    expect(result).toMatchObject({ refundDue: 50 });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(order().pricing.total).toBe(50);
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.refund_required',
      details: expect.objectContaining({ refundDue: 50 }),
    });
    expect(db.auditLogs).toEqual([
      expect.objectContaining({
        action: 'order.refund_required',
        details: expect.objectContaining({ refundDue: 50 }),
      }),
    ]);
  });

  it('interleaving: a payment that commits while the edit waits for the lock is counted, not overwritten', async () => {
    const { db, service, order } = setup();
    db.onLock('orders', () => {
      db.payments.push({ ...paidCash(60), refunds: [], deletedAt: null });
      Object.assign(order(), { paymentStatus: 'partial', balanceDue: 40 });
    });

    await addOne(service, STAFF);

    // 150 total, 60 held → 90 due (stale amountPaid maths would say 150).
    expect(order()).toMatchObject({ paymentStatus: 'partial', balanceDue: 90 });
    expect(order().items).toHaveLength(3);
  });

  it('interleaving: a KDS status write that commits first is not lost by an item add', async () => {
    const { db, service, order } = setup();
    db.onLock('orders', () => {
      order().items[0].status = 'ready';
    });

    await addOne(service, STAFF);

    expect(order().items[0].status).toBe('ready');
    expect(order().items).toHaveLength(3);
  });

  it('a partially paid order stays editable by STAFF and is re-derived', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 70 })],
      payments: [paidCash(30)],
    });
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-1', quantity: 3 } as never,
      STAFF,
    );
    expect(order()).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 170,
    });
  });
});

describe('#6 paid orders need a manager to edit', () => {
  it('STAFF cannot add to, remove from, discount or cancel items on a paid order', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [paidCash(100)],
    });
    await expect(addOne(service, STAFF)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', STAFF),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 5 } as never,
        STAFF,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.cancelItem(
        'r-1',
        'o-1',
        'u-1',
        'i-2',
        { reason: 'other' } as never,
        undefined,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(order().items).toHaveLength(2);
    expect(order().pricing.total).toBe(100);
  });
});

describe('#6 item status transitions (ORD-08)', () => {
  it('a cancelled item cannot be brought back through the status endpoint', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({ items: [item('i-1'), item('i-2', 50, 'cancelled')] }),
      ],
    });
    await expect(
      service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-2', 'pending'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(order().items[1].status).toBe('cancelled');
  });

  it("'cancelled' and unknown values are refused (cancel goes through cancelItem, which re-prices)", async () => {
    const { service } = setup();
    await expect(
      service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-1', 'cancelled'),
    ).rejects.toThrow('cancel-item');
    await expect(
      service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-1', 'foo' as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('served is terminal', async () => {
    const { service } = setup({
      orders: [seedOrder({ items: [item('i-1', 50, 'served'), item('i-2')] })],
    });
    await expect(
      service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-1', 'preparing'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('bulk updates skip cancelled items rather than un-cancelling them', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({ items: [item('i-1'), item('i-2', 50, 'cancelled')] }),
      ],
    });
    const result = await service.bulkUpdateItemStatuses(
      'r-1',
      'o-1',
      'u-1',
      ['i-1', 'i-2'],
      'ready',
    );
    expect(order().items.map((i: any) => i.status)).toEqual([
      'ready',
      'cancelled',
    ]);
    expect(result).toMatchObject({ skippedItemIds: ['i-2'] });
    // Derived order status written in the same locked transaction.
    expect(order().status).toBe('ready');
  });
});

describe('#4 discounts (ORD-07)', () => {
  it.each(['preparing', 'ready', 'serving'])(
    'an open %s bill takes a discount (a ready-to-serve order starts ready; bills are discounted at the end)',
    async (status) => {
      const { service, order } = setup({ orders: [seedOrder({ status })] });
      await service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 10 } as never,
        STAFF,
      );
      expect(order().pricing.discountAmount).toBe(10);
      expect(order().pricing.total).toBe(90);
    },
  );

  it.each(['completed', 'cancelled'])(
    'a %s order refuses a discount',
    async (status) => {
      const { service } = setup({ orders: [seedOrder({ status })] });
      await expect(
        service.applyDiscount(
          'r-1',
          'o-1',
          'u-1',
          { type: 'fixed', value: 10 } as never,
          STAFF,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('STAFF 150% → 400, STAFF above the 20% cap → 403, fixed above the subtotal → 400', async () => {
    const { service, order } = setup();
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'percentage', value: 150 } as never,
        MANAGER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'percentage', value: 30 } as never,
        STAFF,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 101 } as never,
        MANAGER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(order().pricing.total).toBe(100);
  });

  it('MANAGER 100% → total 0, never negative; the order reads paid with nothing due', async () => {
    const { service, order } = setup();
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'percentage', value: 100 } as never,
      MANAGER,
    );
    expect(order().pricing).toMatchObject({ total: 0, discountAmount: 100 });
    expect(order()).toMatchObject({ balanceDue: 0, paymentStatus: 'paid' });
  });

  it('a fixed discount clamps to the subtotal when items are later removed', async () => {
    const { service, order } = setup();
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'fixed', value: 20 } as never,
      STAFF,
    );
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-2',
      { reason: 'other' } as never,
      STAFF,
    );
    // Subtotal 50, discount 20 → 30.
    expect(order().pricing.total).toBe(30);
    expect(order().pricing.total).toBeGreaterThanOrEqual(0);
  });
});

describe('#4 createOrder: tax and service charge from settings, ids within the tenant', () => {
  const dto = (extra: Record<string, unknown> = {}) =>
    ({
      orderType: 'dine_in',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 }],
      ...extra,
    }) as never;

  it('ignores client taxRate / serviceCharge and uses the business settings', async () => {
    const { service, db } = setup({ orders: [] });
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      dto({ taxRate: 0, serviceCharge: 0 }),
      { actorRole: 'staff' },
    );
    const created = db.orders[0];
    // subtotal 100, service 10% (settings.serviceCharge) = 10, and tax 5%
    // (settings.taxRate) on subtotal + service charge = 5.50 (GST applies to
    // the service charge).
    expect(created.pricing).toMatchObject({
      subtotal: 100,
      taxAmount: 5.5,
      serviceCharge: 10,
      serviceChargeRate: 10,
      total: 115.5,
    });
    expect(created.items[0]).toMatchObject({ taxRate: 5 });
    expect(created.balanceDue).toBe(115.5);
  });

  it('a new order marks the sales rollup in its transaction (BE-ANA-10)', async () => {
    const { service, db } = setup({ orders: [] });
    await service.createOrder('r-1', 'u-1', 'Staff', dto(), {
      actorRole: 'staff',
    });
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', db.orders[0].id]),
    );
  });

  it("another tenant's tableId is refused", async () => {
    const { service, db } = setup({
      orders: [],
      tables: [{ id: 't-foreign', businessId: 'r-2', status: 'occupied' }],
    });
    await expect(
      service.createOrder(
        'r-1',
        'u-1',
        'Staff',
        dto({ tableId: 't-foreign' }),
        {},
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.orders).toHaveLength(0);
  });

  it('a STAFF discount above the cap on create is refused', async () => {
    const { service } = setup({ orders: [] });
    await expect(
      service.createOrder(
        'r-1',
        'u-1',
        'Staff',
        dto({ discount: { type: 'percentage', value: 50 } }),
        { actorRole: 'staff' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('#6 order status (ORD-14, ORD-16, ORD-11)', () => {
  it('two completions: the second waits for the lock, sees completed and is refused; stock reconciled once', async () => {
    const { db, service, order, inventory, loyalty } = setup({
      orders: [seedOrder({ customerId: 'c-1' })],
    });
    // An unpaid order closes only on purpose, by a manager (QA P0-1).
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed', closeUnpaid: true } as never,
      { role: 'manager' },
    );
    await expect(
      service.updateOrderStatus(
        'r-1',
        'o-1',
        'u-2',
        { status: 'completed', closeUnpaid: true } as never,
        { role: 'manager' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Reconciled under the lock of the write that won; the refused one never
    // reaches it (and reconcile is idempotent anyway, order-inventory.spec).
    expect(inventory.reconcile).toHaveBeenCalledTimes(1);
    expect(order().status).toBe('completed');
    // The earn runs inside the completing transaction, once (BE-CUS-19);
    // the refused second completion never reaches it.
    expect(loyalty.earnOnCompletionTx).toHaveBeenCalledTimes(1);
    expect(loyalty.earnOnCompletionTx).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      expect.objectContaining({
        id: 'o-1',
        customerId: 'c-1',
        status: 'completed',
      }),
    );
    expect(loyalty.awardPointsForOrder).not.toHaveBeenCalled();
    expect(db.lockLog).toEqual(['orders', 'orders']);
  });

  it('concurrent: the other completion commits while we wait for the lock → 409, no stock write', async () => {
    const { db, service, inventory, order } = setup();
    db.onLock('orders', () => Object.assign(order(), { status: 'completed' }));
    await expect(
      service.updateOrderStatus('r-1', 'o-1', 'u-1', {
        status: 'completed',
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(inventory.reconcile).not.toHaveBeenCalled();
  });

  it('cancelling (or rejecting) an order with money held is refused until it is refunded', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [paidCash(100)],
    });
    const err = await service
      .updateOrderStatus('r-1', 'o-1', 'u-1', { status: 'cancelled' } as never)
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'REFUND_REQUIRED' });
    expect(order().status).toBe('active');
  });

  it('a fully refunded order can be cancelled', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'refunded', balanceDue: 0 })],
      payments: [
        paidCash(100, { status: 'refunded', refunds: [{ amount: 100 }] }),
      ],
    });
    await service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'cancelled',
    } as never);
    expect(order().status).toBe('cancelled');
  });

  it("completing frees only this tenant's table", async () => {
    const { db, service } = setup({
      orders: [seedOrder({ tableId: 't-1' })],
      tables: [
        {
          id: 't-1',
          businessId: 'r-2',
          status: 'occupied',
          currentSession: { orderId: 'x' },
        },
      ],
    });
    await service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'completed',
    } as never);
    expect(db.tables[0]).toMatchObject({ status: 'occupied' });
  });
});

describe('#6 cancelItem of the last item', () => {
  it('cancels the order and emits order.status_changed (coupon release / loyalty reversal listeners)', async () => {
    const { service, order, events } = setup({
      orders: [
        seedOrder({
          items: [item('i-1')],
          pricing: {
            subtotal: 50,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            total: 50,
          },
          balanceDue: 50,
        }),
      ],
    });
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-1',
      { reason: 'other' } as never,
      STAFF,
    );
    expect(order().status).toBe('cancelled');
    expect(events.emit).toHaveBeenCalledWith(
      'order.status_changed',
      expect.objectContaining({ newStatus: 'cancelled', orderId: 'o-1' }),
    );
  });

  it('refuses when money is held on the order', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          items: [item('i-1')],
          paymentStatus: 'partial',
          balanceDue: 20,
          pricing: {
            subtotal: 50,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            total: 50,
          },
        }),
      ],
      payments: [paidCash(30)],
    });
    await expect(
      service.cancelItem(
        'r-1',
        'o-1',
        'u-1',
        'i-1',
        { reason: 'other' } as never,
        STAFF,
      ),
    ).rejects.toThrow('Refund');
    expect(order().status).toBe('active');
    expect(order().items[0].status).toBe('pending');
  });
});

describe('#6 split / merge keep what was paid (ORD-10)', () => {
  it('pay 30 → split off 50 of items: the source owes total − paid, the new order owes its own total', async () => {
    const { service, order, created } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 70 })],
      payments: [paidCash(30)],
    });

    await service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
      itemIds: ['i-2'],
      targetTableId: 't-9',
    } as never);

    expect(order()).toMatchObject({ paymentStatus: 'partial', balanceDue: 20 });
    expect(order().pricing.total).toBe(50);
    expect(created[0]).toMatchObject({
      balanceDue: 50,
      paymentStatus: 'pending',
    });
    // Combined still owed = original remaining balance.
    expect(order().balanceDue + created[0].balanceDue).toBe(70);
  });

  it("split never copies the guest's trackingToken column (unique) onto the new order", async () => {
    const { service, order, created } = setup({
      orders: [
        seedOrder({
          paymentStatus: 'partial',
          balanceDue: 70,
          orderSource: 'customer_qr',
          trackingToken: 'tok',
          customerInfo: { name: 'Guest', trackingToken: 'tok' },
        }),
      ],
      payments: [paidCash(30)],
    });

    await service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
      itemIds: ['i-2'],
      targetTableId: 't-9',
    } as never);

    // A second row with the same token would hit the unique index (P2002).
    expect(created[0].trackingToken).toBeUndefined();
    expect(order().trackingToken).toBe('tok');
  });

  it("split re-points only the moved lines' stock rows to the new order, in this tenant", async () => {
    const { service, created, stockRepoint } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 70 })],
      payments: [paidCash(30)],
    });
    await service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
      itemIds: ['i-2'],
      targetTableId: 't-9',
    } as never);
    expect(stockRepoint).toHaveBeenCalledTimes(1);
    expect(stockRepoint).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        orderId: 'o-1',
        orderLineId: { in: ['i-2'] },
      },
      data: { orderId: created[0].id, reference: created[0].id },
    });
  });

  it('a refused split re-points nothing', async () => {
    const { service, stockRepoint } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 20 })],
      payments: [paidCash(80)],
    });
    await expect(
      service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
        itemIds: ['i-2'],
        targetTableId: 't-9',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stockRepoint).not.toHaveBeenCalled();
  });

  it('refuses a split that would leave less on the source than was already paid', async () => {
    const { service, order, created } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 20 })],
      payments: [paidCash(80)],
    });
    await expect(
      service.splitOrder('r-1', 'o-1', 'u-1', 'Staff', {
        itemIds: ['i-2'],
        targetTableId: 't-9',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(created).toHaveLength(0);
    expect(order().items).toHaveLength(2);
  });

  it('merging cancels the source and emits order.status_changed for it (coupon release / loyalty reversal)', async () => {
    const { db, service, events, order } = setup({
      orders: [
        seedOrder(),
        seedOrder({
          id: 'o-2',
          orderNumber: 'ORD-2',
          items: [item('i-9', 40)],
        }),
      ],
    });

    await service.mergeOrders('r-1', 'o-1', 'u-1', {
      sourceOrderId: 'o-2',
    } as never);

    expect(db.orders.find((o) => o.id === 'o-2').status).toBe('cancelled');
    expect(order().pricing.total).toBe(140);
    expect(events.emit).toHaveBeenCalledWith(
      'order.status_changed',
      expect.objectContaining({
        orderId: 'o-2',
        previousStatus: 'active',
        newStatus: 'cancelled',
      }),
    );
  });

  it("merge re-points every source line's stock rows to the target order", async () => {
    const { service, stockRepoint } = setup({
      orders: [
        seedOrder(),
        seedOrder({
          id: 'o-2',
          orderNumber: 'ORD-2',
          items: [item('i-8', 30), item('i-9', 40)],
        }),
      ],
    });
    await service.mergeOrders('r-1', 'o-1', 'u-1', {
      sourceOrderId: 'o-2',
    } as never);
    expect(stockRepoint).toHaveBeenCalledTimes(1);
    expect(stockRepoint).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        orderId: 'o-2',
        orderLineId: { in: ['i-8', 'i-9'] },
      },
      data: { orderId: 'o-1', reference: 'o-1' },
    });
  });

  it('refuses to merge a source order that has payments', async () => {
    const { db, service, stockRepoint } = setup({
      orders: [seedOrder(), seedOrder({ id: 'o-2', orderNumber: 'ORD-2' })],
      payments: [paidCash(10, { orderId: 'o-2' })],
    });
    await expect(
      service.mergeOrders('r-1', 'o-1', 'u-1', {
        sourceOrderId: 'o-2',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.orders.find((o) => o.id === 'o-2').status).toBe('active');
    expect(stockRepoint).not.toHaveBeenCalled();
  });
});

describe('#6 deleting a paid order (ORD-17)', () => {
  it('is refused once money touched it, so it stays in revenue/GST', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          status: 'completed',
          paymentStatus: 'refunded',
          balanceDue: 0,
        }),
      ],
      payments: [
        paidCash(100, { status: 'refunded', refunds: [{ amount: 100 }] }),
      ],
    });
    await expect(
      service.softDelete('r-1', 'o-1', 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(order().deletedAt).toBeNull();
  });

  it('a cancelled order with no payments can be deleted', async () => {
    const { service, db } = setup({
      orders: [seedOrder({ status: 'cancelled' })],
    });
    await service.softDelete('r-1', 'o-1', 'u-1');
    expect(db.orders[0].deletedAt).toBeInstanceOf(Date);
  });
});

describe('net held stays consistent through edits', () => {
  it('netHeld equals what the payments say after add + remove', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [paidCash(100)],
    });
    await addOne(service, MANAGER);
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-1', MANAGER);
    expect(netHeld(db, 'o-1')).toBe(100);
    expect(db.orders[0]).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
  });
});

describe('#5 re-pricing keeps the per-line tax breakdown', () => {
  const gstPricing = {
    subtotal: 200,
    taxRate: 11.5,
    taxAmount: 23,
    discountAmount: 0,
    serviceCharge: 0,
    total: 223,
    taxContext: {
      mode: 'regime',
      regime: 'gst_india',
      regionCode: '29',
      placeOfSupply: '29',
    },
  };
  const rated = (id: string, rate: number) => ({
    ...item(id, 100),
    taxRate: rate,
  });

  it('cancelling the 18% item on a 5%/18% order leaves 105 with the CGST/SGST split', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          items: [rated('i-5', 5), rated('i-18', 18)],
          pricing: gstPricing,
          balanceDue: 223,
        }),
      ],
    });

    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-18',
      { reason: 'other' } as never,
      STAFF,
    );

    expect(order().pricing).toMatchObject({ taxAmount: 5, total: 105 });
    expect(order().pricing.taxBreakdown.componentTotals).toEqual({
      CGST: 2.5,
      SGST: 2.5,
    });
    expect(order().balanceDue).toBe(105);
  });

  it('a discount applied later is taken off before tax, per line', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          items: [rated('i-5', 5), rated('i-18', 18)],
          pricing: gstPricing,
          balanceDue: 223,
        }),
      ],
    });
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'percentage', value: 10 } as never,
      STAFF,
    );
    // 90 @5% + 90 @18% = 4.50 + 16.20 tax.
    expect(order().pricing).toMatchObject({
      discountAmount: 20,
      taxAmount: 20.7,
      total: 200.7,
    });
  });

  it('a legacy order (no per-line data) re-prices at its stored blended rate', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          pricing: {
            subtotal: 100,
            taxRate: 12,
            taxAmount: 12,
            discountAmount: 0,
            serviceCharge: 0,
            total: 112,
          },
          balanceDue: 112,
        }),
      ],
    });
    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-2',
      { reason: 'other' } as never,
      STAFF,
    );
    expect(order().pricing).toMatchObject({
      subtotal: 50,
      taxAmount: 6,
      total: 56,
    });
  });
});

describe('legacy orders keep their original formula (round 2, item 5)', () => {
  const legacyPricing = {
    subtotal: 100,
    taxRate: 10,
    taxAmount: 10,
    discountType: 'percentage',
    discountValue: 20,
    discountAmount: 20,
    serviceCharge: 5,
    total: 95,
    taxBreakdown: { items: [], componentTotals: { CGST: 5, SGST: 5 } },
  };

  it('a legacy order with a discount and a service charge, edited, keeps the old formula', async () => {
    const { service, order } = setup({
      orders: [seedOrder({ pricing: legacyPricing, balanceDue: 95 })],
    });

    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-2',
      { reason: 'other' } as never,
      STAFF,
    );

    // Old: subtotal 50 + tax 10% of 50 (pre-discount) − 20% discount + flat 5
    //      = 50 + 5 − 10 + 5 = 50. (The new formula would give 49.50.)
    expect(order().pricing).toMatchObject({
      subtotal: 50,
      taxAmount: 5,
      discountAmount: 10,
      serviceCharge: 5,
      total: 50,
    });
    // The stored GST split is kept, scaled to the new tax.
    expect(order().pricing.taxBreakdown.componentTotals).toEqual({
      CGST: 2.5,
      SGST: 2.5,
    });
    expect(order().pricing.taxContext).toBeUndefined();
  });

  it('the same edit on a new order uses the new formula', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          items: [
            { ...item('i-1'), taxRate: 10 },
            { ...item('i-2'), taxRate: 10 },
          ],
          pricing: {
            ...legacyPricing,
            taxContext: { mode: 'flat' },
          },
          balanceDue: 95,
        }),
      ],
    });

    await service.cancelItem(
      'r-1',
      'o-1',
      'u-1',
      'i-2',
      { reason: 'other' } as never,
      STAFF,
    );

    // New: (50 − 10 discount + 5 service) = 45 taxable, 10% = 4.50 → 49.50.
    expect(order().pricing).toMatchObject({ taxAmount: 4.5, total: 49.5 });
  });
});

describe('POS quote (round 2, item 7)', () => {
  const cart = (extra: Record<string, unknown> = {}) =>
    ({
      orderType: 'dine_in',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 }],
      ...extra,
    }) as never;

  it('returns exactly what createOrder would price, and writes nothing', async () => {
    const { service, db } = setup({ orders: [] });

    const quote = await service.quoteOrder('r-1', cart(), STAFF);

    // subtotal 100, service 10% = 10, tax 5% of 110 = 5.50 (settings).
    expect(quote).toMatchObject({
      currency: 'INR',
      pricing: {
        subtotal: 100,
        serviceCharge: 10,
        taxAmount: 5.5,
        total: 115.5,
      },
    });
    expect(db.orders).toHaveLength(0);
    expect(db.auditLogs).toHaveLength(0);

    await service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });
    expect(db.orders[0].pricing.total).toBe(quote.pricing.total);
  });

  it('QA P0-4: takeaway and delivery take no service charge; dine-in does', async () => {
    const { service, db } = setup({ orders: [] });
    const away = await service.quoteOrder(
      'r-1',
      cart({ orderType: 'takeaway' }),
      STAFF,
    );
    // subtotal 100, no service charge, tax 5 % of 100 = 5.
    expect(away.pricing).toMatchObject({
      subtotal: 100,
      serviceCharge: 0,
      taxAmount: 5,
      total: 105,
    });
    expect(away.pricing.serviceChargeRate).toBeUndefined();
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      cart({ orderType: 'takeaway' }),
      { actorRole: 'staff' },
    );
    expect(db.orders[0].pricing).toMatchObject({
      serviceCharge: 0,
      total: 105,
    });
    const dine = await service.quoteOrder('r-1', cart(), STAFF);
    expect(dine.pricing).toMatchObject({ serviceCharge: 10, total: 115.5 });
  });

  it('only prices this business’s own menu items (unknown / foreign ids → 400)', async () => {
    const { service } = setup({ orders: [] });
    const menuService = (service as any).menuService;
    await expect(
      service.quoteOrder(
        'r-1',
        cart({
          items: [
            {
              menuItemId: 'm-other-tenant',
              name: 'X',
              quantity: 1,
              basePrice: 1,
            },
          ],
        }),
        STAFF,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(menuService.getMenu).toHaveBeenCalledWith('r-1');
  });

  it('applies the same discount rules (STAFF above the cap → 403)', async () => {
    const { service } = setup({ orders: [] });
    await expect(
      service.quoteOrder(
        'r-1',
        cart({ discount: { type: 'percentage', value: 50 } }),
        STAFF,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const ok = await service.quoteOrder(
      'r-1',
      cart({ discount: { type: 'percentage', value: 10 } }),
      STAFF,
    );
    // 100 − 10 = 90; service 9; tax 5% of 99 = 4.95 → 103.95
    expect(ok.pricing).toMatchObject({ discountAmount: 10, total: 103.95 });
  });
});

describe('orders with modifiers priced by real option ids (launch blocker)', () => {
  const menuWithModifiers = {
    items: [
      {
        id: 'm-1',
        name: 'Burger',
        price: 100,
        isAvailable: true,
        categoryId: 'c-1',
        modifiers: {
          sizes: [{ id: 'sz-lg', name: 'Large', price: 20 }],
          spiceLevels: [{ id: 'sp-hot', name: 'Hot', price: 5 }],
          addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 10 }],
        },
        // BE-43: only groups attached to the item are its options.
        modifierGroupIds: ['g-1'],
      },
      {
        id: 'm-2',
        name: 'Fries',
        price: 60,
        isAvailable: true,
        categoryId: 'c-1',
      },
      {
        id: 'm-meal',
        name: 'Meal',
        price: 200,
        isAvailable: true,
        categoryId: 'c-1',
        modifierGroupIds: ['g-drink'],
      },
      {
        id: 'm-combo',
        name: 'Burger combo',
        price: 150,
        isAvailable: true,
        categoryId: 'c-1',
        isCombo: true,
        comboComponents: [
          { menuItemId: 'm-1', name: 'Burger', quantity: 1 },
          { menuItemId: 'm-off', name: 'Shake', quantity: 1 },
        ],
      },
      {
        id: 'm-off',
        name: 'Shake',
        price: 90,
        isAvailable: false,
        categoryId: 'c-1',
      },
    ],
    categories: [],
    modifierGroups: [
      {
        id: 'g-1',
        name: 'Sauce',
        multiSelect: true,
        maxSelections: 2,
        options: [
          { id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 },
          { id: 'grp-mayo', name: 'Mayo', price: 2 },
          { id: 'grp-chilli', name: 'Chilli', price: 4 },
        ],
      },
      {
        id: 'g-drink',
        name: 'Drink',
        required: true,
        options: [{ id: 'grp-cola', name: 'Cola', price: 40 }],
      },
    ],
  };
  const cart = (modifiers: Record<string, unknown>) =>
    ({
      orderType: 'takeaway',
      items: [
        {
          menuItemId: 'm-1',
          name: 'Burger',
          quantity: 2,
          basePrice: 100,
          modifiers,
        },
      ],
    }) as never;
  const realModifiers = {
    size: { id: 'sz-lg', name: 'Large', price: 20 },
    spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
    addOns: [
      { id: 'ao-cheese', name: 'Cheese', price: 10 },
      { id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 },
    ],
  };
  const withModifierMenu = () => {
    const ctx = setup({ orders: [] });
    (ctx.service as any).menuService.getMenu.mockResolvedValue(
      menuWithModifiers,
    );
    return ctx;
  };

  it('creates and quotes an order with size, spice and add-on modifiers (item + group options)', async () => {
    const { service, db } = withModifierMenu();

    const quote = await service.quoteOrder('r-1', cart(realModifiers), STAFF);
    await service.createOrder('r-1', 'u-1', 'Staff', cart(realModifiers), {
      actorRole: 'staff',
    });

    // (100 + 20 + 5 + 10 + 3) × 2 = 276; a takeaway takes no service
    // charge (QA P0-4); tax 5% of 276 = 13.80 → 289.80
    expect(quote.pricing).toMatchObject({
      subtotal: 276,
      serviceCharge: 0,
      taxAmount: 13.8,
      total: 289.8,
    });
    expect(db.orders).toHaveLength(1);
    expect(db.orders[0].pricing.total).toBe(quote.pricing.total);
    expect(db.orders[0].items[0]).toMatchObject({
      totalPrice: 276,
      modifiers: { size: { id: 'sz-lg' } },
    });
  });

  it('rejects modifier ids that are not on this menu (e.g. a generated UUID)', async () => {
    const { service, db } = withModifierMenu();
    for (const bad of [
      { size: { id: 'a1b2c3d4-random', name: 'Large', price: 20 } },
      { spiceLevel: { id: 'nope', name: 'Hot', price: 5 } },
      { addOns: [{ id: 'other-tenant-addon', name: 'Cheese', price: 10 }] },
    ]) {
      await expect(
        service.quoteOrder('r-1', cart(bad), STAFF),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.createOrder('r-1', 'u-1', 'Staff', cart(bad), {}),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(db.orders).toHaveLength(0);
  });

  it('rejects a real option id with a tampered price', async () => {
    const { service } = withModifierMenu();
    await expect(
      service.quoteOrder(
        'r-1',
        cart({ size: { id: 'sz-lg', name: 'Large', price: 0 } }),
        STAFF,
      ),
    ).rejects.toThrow('Price mismatch');
  });

  const line = (menuItemId: string, extra: Record<string, unknown> = {}) => {
    const mi = menuWithModifiers.items.find((i) => i.id === menuItemId)!;
    return {
      menuItemId,
      name: mi.name,
      quantity: 1,
      basePrice: mi.price,
      ...extra,
    };
  };
  const order = (items: unknown[], extra: Record<string, unknown> = {}) =>
    ({ orderType: 'takeaway', items, ...extra }) as never;
  const invalid = (reason: string) => ({
    response: expect.objectContaining({
      code: 'ORDER_ITEM_INVALID',
      details: expect.objectContaining({ reason }),
    }),
  });

  it('stores the menu names and prices, never the client ones', async () => {
    const { service, db } = withModifierMenu();
    await service.createOrder(
      'r-1',
      'u-1',
      'Staff',
      order([
        line('m-1', {
          name: 'FREE burger',
          modifiers: {
            addOns: [{ id: 'grp-extra-sauce', name: 'Gold leaf', price: 3 }],
          },
        }),
      ]),
      { actorRole: 'staff' },
    );
    expect(db.orders[0].items[0]).toMatchObject({
      name: 'Burger',
      basePrice: 100,
      totalPrice: 103,
      modifiers: {
        addOns: [{ id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 }],
      },
    });
  });

  it('rejects an option of a modifier group the item does not carry', async () => {
    const { service, db } = withModifierMenu();
    const body = order([
      line('m-2', {
        modifiers: {
          addOns: [{ id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 }],
        },
      }),
    ]);
    await expect(service.quoteOrder('r-1', body, STAFF)).rejects.toMatchObject(
      invalid('option_unknown'),
    );
    await expect(
      service.createOrder('r-1', 'u-1', 'Staff', body, {}),
    ).rejects.toMatchObject(invalid('option_unknown'));
    expect(db.orders).toHaveLength(0);
  });

  it('enforces the group maximum and a required group, on quote and create', async () => {
    const { service, db } = withModifierMenu();
    const tooMany = order([
      line('m-1', {
        modifiers: {
          addOns: [
            { id: 'grp-extra-sauce', name: 'Extra sauce', price: 3 },
            { id: 'grp-mayo', name: 'Mayo', price: 2 },
            { id: 'grp-chilli', name: 'Chilli', price: 4 },
          ],
        },
      }),
    ]);
    await expect(
      service.quoteOrder('r-1', tooMany, STAFF),
    ).rejects.toMatchObject(invalid('group_max_selections'));
    const noDrink = order([line('m-meal')]);
    await expect(
      service.createOrder('r-1', 'u-1', 'Staff', noDrink, {}),
    ).rejects.toMatchObject(invalid('group_min_selections'));
    expect(db.orders).toHaveLength(0);

    const withDrink = order([
      line('m-meal', {
        modifiers: { addOns: [{ id: 'grp-cola', name: 'Cola', price: 40 }] },
      }),
    ]);
    const quote = await service.quoteOrder('r-1', withDrink, STAFF);
    expect(quote.lines).toEqual([
      expect.objectContaining({
        lineIndex: 0,
        menuItemId: 'm-meal',
        basePrice: 200,
        modifierUnitPrice: 40,
        totalPrice: 240,
      }),
    ]);
  });

  it('refuses a combo whose component is unavailable, a stale item price and an 86d item', async () => {
    const { service, db } = withModifierMenu();
    await expect(
      service.createOrder('r-1', 'u-1', 'Staff', order([line('m-combo')]), {}),
    ).rejects.toMatchObject(invalid('combo_component_unavailable'));
    await expect(
      service.quoteOrder('r-1', order([line('m-2', { basePrice: 1 })]), STAFF),
    ).rejects.toMatchObject(invalid('item_price_changed'));
    await expect(
      service.quoteOrder('r-1', order([line('m-off')]), STAFF),
    ).rejects.toMatchObject(invalid('item_unavailable'));
    expect(db.orders).toHaveLength(0);
  });

  it('adding items to an open order goes through the same pricing', async () => {
    const { service, db } = withModifierMenu();
    db.orders.push(seedOrder());
    await expect(
      service.addItemsToOrder(
        'r-1',
        'o-1',
        'u-1',
        {
          items: [
            line('m-2', {
              modifiers: {
                addOns: [{ id: 'grp-mayo', name: 'Mayo', price: 2 }],
              },
            }),
          ],
        } as never,
        STAFF,
      ),
    ).rejects.toMatchObject(invalid('option_unknown'));
    await service.addItemsToOrder(
      'r-1',
      'o-1',
      'u-1',
      { items: [line('m-2', { name: 'cheap fries' })] } as never,
      STAFF,
    );
    expect(db.orders.find((o) => o.id === 'o-1').items.at(-1)).toMatchObject({
      name: 'Fries',
      basePrice: 60,
      totalPrice: 60,
    });
  });
});

describe('GST: POS orders use the tax regime and each item own rate', () => {
  it('rates each line from the menu under the regime, with the CGST/SGST split', async () => {
    const ctx = setup({ orders: [] });
    const svc = ctx.service as any;
    svc.menuService.getMenu.mockResolvedValue({
      items: [
        {
          id: 'm-5',
          name: 'Bread',
          price: 100,
          isAvailable: true,
          customTaxRate: 5,
        },
        { id: 'm-18', name: 'Soda', price: 100, isAvailable: true },
      ],
      categories: [],
      modifierGroups: [],
    });
    svc.taxService.getSettings.mockResolvedValue({
      enabled: true,
      regime: 'gst_india',
      regionCode: '29',
      defaultTaxRate: 18,
    });
    // quoteOrder and createOrder read the tax settings off the outlet row
    // (perf PR 2), so they live where the database keeps them.
    ctx.db.restaurants[0].settings = {
      taxRate: '5',
      tax: {
        enabled: true,
        regime: 'gst_india',
        regionCode: '29',
        defaultTaxRate: 18,
      },
    };
    const body = {
      orderType: 'takeaway',
      items: [
        { menuItemId: 'm-5', name: 'Bread', quantity: 1, basePrice: 100 },
        { menuItemId: 'm-18', name: 'Soda', quantity: 1, basePrice: 100 },
      ],
    } as never;

    const quote = await ctx.service.quoteOrder('r-1', body, STAFF);
    await ctx.service.createOrder('r-1', 'u-1', 'Staff', body, {});

    // 5 + 18, not the flat 5% on both (10).
    expect(quote.pricing).toMatchObject({ taxAmount: 23, total: 223 });
    expect(quote.pricing.taxBreakdown?.componentTotals).toEqual({
      CGST: 11.5,
      SGST: 11.5,
    });
    expect(quote.lines.map((l) => l.taxRate)).toEqual([5, 18]);
    expect(ctx.db.orders[0].pricing.total).toBe(223);
    expect(ctx.db.orders[0].items.map((i: any) => i.taxRate)).toEqual([5, 18]);
  });
});

describe('OFF-04: the offline pricing kit', () => {
  it('carries the same tax inputs createOrder uses, with no customer', async () => {
    const ctx = setup({ orders: [] });
    const svc = ctx.service as any;
    svc.taxService.getSettings.mockResolvedValue({
      enabled: true,
      regime: 'gst_india',
      regionCode: '29',
      defaultTaxRate: 18,
    });
    ctx.db.restaurants[0].settings = { taxRate: '5', serviceCharge: 10 };
    const kit = await ctx.service.offlinePricingKit('r-1');
    expect(kit).toMatchObject({
      tax: { mode: 'regime', regime: 'gst_india', regionCode: '29' },
      regimeDefaultRate: 18,
      flatRate: 5,
      serviceChargeRate: 10,
      taxVersion: 0,
    });
  });

  it('a tax settings read that fails fails the kit (never a silent flat, untaxed kit)', async () => {
    const ctx = setup({ orders: [] });
    const svc = ctx.service as any;
    svc.taxService.getSettings.mockRejectedValue(new Error('db down'));
    await expect(ctx.service.offlinePricingKit('r-1')).rejects.toThrow(
      'db down',
    );
  });

  it('a business with tax off gets the flat context and no service charge', async () => {
    const ctx = setup({ orders: [] });
    ctx.db.restaurants[0].settings = {};
    const kit = await ctx.service.offlinePricingKit('r-1');
    expect(kit).toEqual({
      tax: { mode: 'flat' },
      regimeDefaultRate: 0,
      flatRate: 0,
      serviceChargeRate: null,
      taxVersion: 0,
      // OFF-05a: the tracking prefix, from the first FRONTEND_URL origin.
      trackingBase: process.env.FRONTEND_URL
        ? expect.stringMatching(/\/order\/track\/$/)
        : null,
      // CQ-23 (PD-14): no kitchen screen switched on.
      kitchenDisplay: false,
    });
  });
});

describe('BE-24: re-pricing keeps the delivery fee', () => {
  it('adding an item re-prices the food and keeps the fee once', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          orderType: 'delivery',
          balanceDue: 140,
          items: [
            { ...item('i-1'), taxRate: 0 },
            { ...item('i-2'), taxRate: 0 },
          ],
          pricing: {
            subtotal: 100,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            serviceCharge: 0,
            deliveryFee: 40,
            total: 140,
            taxContext: { mode: 'flat' },
          },
        }),
      ],
    });

    await addOne(service, MANAGER);

    expect(order().pricing).toMatchObject({
      deliveryFee: 40,
      total: expect.any(Number),
    });
    const p = order().pricing as {
      subtotal: number;
      taxAmount: number;
      serviceCharge: number;
      total: number;
    };
    expect(p.total).toBeCloseTo(
      p.subtotal + p.serviceCharge + p.taxAmount + 40,
      2,
    );
  });
});

/** In-memory `managerApproval` table with one issued token (BE-POS-03). */
function approvalTable(
  token: string,
  over: Record<string, unknown> = {},
): { rows: Record<string, any>[]; client: any } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const {
    hashApprovalToken,
  } = require('src/modules/manager-approval/manager-approval.tokens');
  const rows: Record<string, any>[] = [
    {
      id: 'ap-1',
      businessId: 'r-1',
      approverMemberId: 'bu-mgr',
      approverUserId: 'u-mgr',
      requestedByUserId: 'u-1',
      action: 'discount',
      discountType: 'percentage',
      discountValue: '30.00',
      orderId: null,
      tokenHash: hashApprovalToken(token),
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      usedOnOrderId: null,
      ...over,
    },
  ];
  const client = {
    findUnique: jest.fn(({ where }: any) =>
      Promise.resolve(
        rows.find((r) => r.tokenHash === where.tokenHash) ?? null,
      ),
    ),
    updateMany: jest.fn(({ where, data }: any) => {
      const hit = rows.filter(
        (r) =>
          r.id === where.id &&
          r.businessId === where.businessId &&
          r.usedAt === null &&
          r.expiresAt > where.expiresAt.gt,
      );
      hit.forEach((r) => Object.assign(r, data));
      return Promise.resolve({ count: hit.length });
    }),
  };
  return { rows, client };
}

describe('BE-POS-03: apply-discount with a manager approval', () => {
  it('STAFF above the cap: refused without, applied once with an approval', async () => {
    const { db, service, order } = setup();
    const approvals = approvalTable('tok-9', { orderId: 'o-1' });
    db.client.managerApproval = approvals.client;
    const staff = { role: 'staff', userId: 'u-1' };

    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'percentage', value: 30 } as never,
        staff,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });

    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'percentage', value: 30, managerApprovalToken: 'tok-9' } as never,
      staff,
    );
    expect(order().pricing).toMatchObject({ discountAmount: 30 });
    expect(order().discountsApplied.at(-1)).toMatchObject({
      approvedBy: 'u-mgr',
    });
    expect(approvals.rows[0].usedOnOrderId).toBe('o-1');

    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        {
          type: 'percentage',
          value: 30,
          managerApprovalToken: 'tok-9',
        } as never,
        staff,
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });

  it('an approval bound to another order is refused', async () => {
    const { db, service } = setup();
    db.client.managerApproval = approvalTable('tok-9', {
      orderId: 'o-other',
    }).client;
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        {
          type: 'percentage',
          value: 30,
          managerApprovalToken: 'tok-9',
        } as never,
        { role: 'staff', userId: 'u-1' },
      ),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_APPROVAL_EXPIRED' } });
  });
});

describe('BE-POS-02: a dine-in order takes its table in the order transaction', () => {
  const dineIn = (tableId: string, extra: Record<string, unknown> = {}) =>
    ({
      orderType: 'dine_in',
      tableId,
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 }],
      ...extra,
    }) as never;
  const table = (status: string, extra: Record<string, unknown> = {}) => ({
    id: 't-1',
    businessId: 'r-1',
    status,
    currentSession: null,
    ...extra,
  });

  it('seats a free table with a session naming the order', async () => {
    const { service, db } = setup({ orders: [], tables: [table('available')] });
    const { order } = await service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      dineIn('t-1'),
      {},
    );
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        staffId: 'u-1',
        staffName: 'Asha',
      },
    });
    expect(db.auditLogs.map((a) => a.action)).toContain('START_SESSION');
    // BE-TBL-03: the floor hears about it after commit.
    expect(emitTableUpdated).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      'occupied',
      'session_started',
    );
  });

  it('the created order carries its table from the ownership check, as the old include did (perf PR 2)', async () => {
    const { service, db } = setup({
      orders: [],
      tables: [
        table('available', {
          tableNumber: 'T1',
          displayName: 'Window',
          capacity: 4,
        }),
      ],
    });
    const create = jest.spyOn(db.client.order, 'create');
    const { order } = await service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      dineIn('t-1'),
      {},
    );
    // No include: the insert doesn't read itself and its table back.
    expect(
      (create.mock.calls[0][0] as { include?: unknown }).include,
    ).toBeUndefined();
    expect((order as { table?: unknown }).table).toMatchObject({ id: 't-1' });
    // A takeaway order has no table.
    const takeaway = await service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      {
        orderType: 'takeaway',
        items: [
          { menuItemId: 'm-1', name: 'Item', quantity: 1, basePrice: 50 },
        ],
      } as never,
      {},
    );
    expect((takeaway.order as { table?: unknown }).table).toBeNull();
  });

  describe('a walk-in on a reserved table (QA P1-6)', () => {
    // The business is on UTC (no timezone set); noon there.
    beforeEach(() => {
      jest.useFakeTimers({
        now: new Date('2026-10-20T12:00:00Z'),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'queueMicrotask',
        ],
      });
    });
    afterEach(() => jest.useRealTimers());
    const booking = (time: string, extra: Record<string, unknown> = {}) => ({
      id: 'res-1',
      businessId: 'r-1',
      tableId: 't-1',
      customerName: 'Priya',
      partySize: 4,
      reservationDate: '2026-10-20',
      reservationTime: time,
      status: 'confirmed',
      ...extra,
    });

    it('asks staff when the booking is due: TABLE_RESERVED_NOW, nothing created', async () => {
      const { service, db } = setup({
        orders: [],
        tables: [table('reserved')],
        reservations: [booking('12:30')],
      });
      const err = await service
        .createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {})
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: 'TABLE_RESERVED_NOW',
        details: {
          tableId: 't-1',
          reservation: {
            id: 'res-1',
            customerName: 'Priya',
            time: '12:30',
            partySize: 4,
          },
        },
      });
      expect(db.orders).toHaveLength(0);
      expect(db.tables[0].status).toBe('reserved');
    });

    it('a late booking (time passed) still asks', async () => {
      const { service } = setup({
        orders: [],
        tables: [table('reserved')],
        reservations: [booking('11:00')],
      });
      await expect(
        service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {}),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('seat_booking seats the table and marks the booking seated after commit', async () => {
      const { service, db } = setup({
        orders: [],
        tables: [table('reserved')],
        reservations: [booking('12:15')],
      });
      await service.createOrder(
        'r-1',
        'u-1',
        'Asha',
        dineIn('t-1', { tableChoice: 'seat_booking' }),
        {},
      );
      expect(db.tables[0].status).toBe('occupied');
      expect(
        (service as any).tableService.seatReservationForTable,
      ).toHaveBeenCalledWith('r-1', 't-1');
    });

    it('walk_in seats the walk-in and leaves the booking waiting', async () => {
      const { service, db } = setup({
        orders: [],
        tables: [table('reserved')],
        reservations: [booking('12:15')],
      });
      await service.createOrder(
        'r-1',
        'u-1',
        'Asha',
        dineIn('t-1', { tableChoice: 'walk_in' }),
        {},
      );
      expect(db.tables[0].status).toBe('occupied');
      expect(
        (service as any).tableService.seatReservationForTable,
      ).not.toHaveBeenCalled();
      expect(db.reservations[0].status).toBe('confirmed');
    });

    it('a booking later today never asks; the walk-in sits and the booking is untouched', async () => {
      const { service, db } = setup({
        orders: [],
        tables: [table('reserved')],
        reservations: [booking('20:00')],
      });
      await service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {});
      expect(db.tables[0].status).toBe('occupied');
      expect(
        (service as any).tableService.seatReservationForTable,
      ).not.toHaveBeenCalled();
    });
  });

  it('attaches the order to a session seated without one, and leaves another order’s session alone', async () => {
    const seated = setup({
      orders: [],
      tables: [
        table('occupied', {
          currentSession: { startedAt: 'x', customerCount: 4 },
        }),
      ],
    });
    const { order } = await seated.service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      dineIn('t-1'),
      {},
    );
    expect(seated.db.tables[0].currentSession).toEqual({
      startedAt: 'x',
      customerCount: 4,
      orderId: order.id,
      orderNumber: order.orderNumber,
    });
    expect(emitTableUpdated).toHaveBeenLastCalledWith(
      expect.anything(),
      'r-1',
      't-1',
      'occupied',
      'order_attached',
    );
    (emitTableUpdated as jest.Mock).mockClear();

    const busy = setup({
      orders: [],
      tables: [
        table('occupied', {
          currentSession: { orderId: 'o-first', orderNumber: 'ORD-1' },
        }),
      ],
    });
    await busy.service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {});
    expect(busy.db.tables[0].currentSession).toEqual({
      orderId: 'o-first',
      orderNumber: 'ORD-1',
    });
    expect(busy.db.orders).toHaveLength(1);
    // Nothing changed on that table, so no ping.
    expect(emitTableUpdated).not.toHaveBeenCalled();
  });

  it('refuses a table out of service, writing no order', async () => {
    const { service, db } = setup({
      orders: [],
      tables: [table('out_of_service')],
    });
    await expect(
      service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {}),
    ).rejects.toThrow('Table is out of service');
    expect(db.orders).toHaveLength(0);
  });

  it('a later failure in the transaction rolls the table back too', async () => {
    const { service, db } = setup({ orders: [], tables: [table('available')] });
    db.client.outboxEvent.create.mockRejectedValueOnce(new Error('boom'));
    await expect(
      service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {}),
    ).rejects.toThrow('boom');
    expect(db.tables[0]).toMatchObject({
      status: 'available',
      currentSession: null,
    });
  });

  it('with the tables feature off, no table is touched', async () => {
    const { service, db } = setup({ orders: [], tables: [table('available')] });
    db.restaurants[0].enabledFeatures = [];
    await service.createOrder('r-1', 'u-1', 'Asha', dineIn('t-1'), {});
    expect(db.tables[0].status).toBe('available');
    expect(db.orders).toHaveLength(1);
  });

  it('takeaway with a tableId does not touch the table', async () => {
    const { service, db } = setup({ orders: [], tables: [table('available')] });
    await service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      dineIn('t-1', { orderType: 'takeaway' }),
      {},
    );
    expect(db.tables[0].status).toBe('available');
  });
});

describe('BE-POS-04: first KOT print, then reprints', () => {
  it('print-kot is audited as the first print, the next one as a reprint', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          items: [item('i-1'), { ...item('i-2'), status: 'cancelled' }],
        }),
      ],
    });
    const first = await service.printKot('r-1', 'o-1', 'u-1');
    expect(first.kot).toMatchObject({ isReprint: false, orderNumber: 'ORD-1' });
    expect(first.kot.items.map((i) => i.id)).toEqual(['i-1']);
    // A second "first print" (another till) is a reprint.
    const again = await service.printKot('r-1', 'o-1', 'u-2');
    expect(again.kot.isReprint).toBe(true);
    const reprint = await service.reprintKot('r-1', 'o-1', 'u-1');
    expect(reprint.kot).toMatchObject({ isReprint: true });
    expect(order().auditTrail.map((e: any) => e.action)).toEqual([
      'order.kot_printed',
      'order.kot_reprinted',
      'order.kot_reprinted',
    ]);
  });

  it('another tenant’s order is not found', async () => {
    const { service } = setup();
    await expect(service.printKot('r-2', 'o-1', 'u-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('i18n PR 4: each line carries the menu name in hi/mr, read from this business only', async () => {
    const { service, db } = setup({
      orders: [
        seedOrder({
          items: [
            item('i-1'),
            // A guest line keeps the names it was placed with.
            {
              ...item('i-2'),
              menuItemId: 'm-2',
              translations: { hi: { name: 'अपना' } },
            },
          ],
        }),
      ],
    });
    // CAT-5: one catalog read (here answering as stale rows: the copy).
    const $queryRaw = jest.fn().mockResolvedValue(
      staleCatalogRow({
        categories: {
          items: [
            {
              id: 'm-1',
              name: 'Dish',
              translations: { mr: { name: 'पदार्थ' } },
            },
          ],
        },
      }),
    );
    (db.client as any).$queryRaw = $queryRaw;
    const res = await service.printKot('r-1', 'o-1', 'u-1');
    expect(
      res.kot.items.map((i: any) => [i.id, i.totalPrice, i.translations]),
    ).toEqual([
      ['i-1', 50, { mr: { name: 'पदार्थ' } }],
      ['i-2', 50, { hi: { name: 'अपना' } }],
    ]);
    // Only the line without names is looked up, in this business's menu.
    expect($queryRaw).toHaveBeenCalledTimes(1);
    const [[statement]] = $queryRaw.mock.calls as [[{ values: unknown[] }]];
    expect(isCatalogRead(statement)).toBe(true);
    expect(scopedBusinessId(statement)).toBe('r-1');
    expect(statement.values).toContainEqual(['m-1']);
  });
});

describe('i18n PR 4: POS order lines keep the menu names in hi/mr', () => {
  const cart = () =>
    ({
      orderType: 'dine_in',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 }],
    }) as never;

  it('stamps the names only, with the same prices and totals as without them', async () => {
    const plain = setup({ orders: [] });
    await plain.service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });

    const translated = setup({ orders: [] });
    const menuService = (translated.service as any).menuService;
    const base = await menuService.getMenu('r-1');
    menuService.getMenu.mockResolvedValue({
      ...base,
      items: base.items.map((i: any) => ({
        ...i,
        translations: { mr: { name: 'पदार्थ', description: 'नाही' } },
      })),
    });
    await translated.service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });

    const a = plain.db.orders[0];
    const b = translated.db.orders[0];
    expect(b.items[0].translations).toEqual({ mr: { name: 'पदार्थ' } });
    expect(a.items[0]).not.toHaveProperty('translations');
    expect(b.pricing).toEqual(a.pricing);
    expect(
      b.items.map((i: any) => [i.name, i.basePrice, i.totalPrice]),
    ).toEqual(a.items.map((i: any) => [i.name, i.basePrice, i.totalPrice]));
  });
  it('adding items to an open order: names stamped, the order prices exactly the same', async () => {
    const plain = setup();
    await addOne(plain.service);
    const translated = setup();
    const menuService = (translated.service as any).menuService;
    const base = await menuService.getMenu('r-1');
    menuService.getMenu.mockResolvedValue({
      ...base,
      items: base.items.map((i: any) => ({
        ...i,
        translations: { hi: { name: 'पदार्थ' } },
      })),
    });
    await addOne(translated.service);
    const a = plain.order();
    const b = translated.order();
    expect(b.items.at(-1).translations).toEqual({ hi: { name: 'पदार्थ' } });
    expect(b.pricing).toEqual(a.pricing);
    expect(b.balanceDue).toEqual(a.balanceDue);
  });
});

describe('CQ-20: order lines carry the veg mark as sold (KDS / KOT)', () => {
  const withVeg = async (veg: unknown) => {
    const t = setup({ orders: [] });
    const menuService = (t.service as any).menuService;
    const base = await menuService.getMenu('r-1');
    menuService.getMenu.mockResolvedValue({
      ...base,
      items: base.items.map((i: any) => ({ ...i, isVegetarian: veg })),
    });
    return t;
  };
  const cart = () =>
    ({
      orderType: 'dine_in',
      items: [{ menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 }],
    }) as never;

  it('a new order stamps the mark only; prices and totals are unchanged', async () => {
    const plain = setup({ orders: [] });
    await plain.service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });
    const nonVeg = await withVeg(false);
    await nonVeg.service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });
    const a = plain.db.orders[0];
    const b = nonVeg.db.orders[0];
    expect(b.items[0].isVegetarian).toBe(false);
    expect(b.pricing).toEqual(a.pricing);
    expect(b.items[0].totalPrice).toEqual(a.items[0].totalPrice);
  });

  it('an unmarked item (null) leaves the line as before', async () => {
    const t = await withVeg(null);
    await t.service.createOrder('r-1', 'u-1', 'Staff', cart(), {
      actorRole: 'staff',
    });
    expect(t.db.orders[0].items[0]).not.toHaveProperty('isVegetarian');
  });

  it('items added to an open order are stamped too', async () => {
    const t = setup();
    const menuService = (t.service as any).menuService;
    const base = await menuService.getMenu('r-1');
    menuService.getMenu.mockResolvedValue({
      ...base,
      items: base.items.map((i: any) => ({ ...i, isVegetarian: true })),
    });
    await addOne(t.service);
    expect(t.order().items.at(-1).isVegetarian).toBe(true);
  });
});

describe('QA fix PR 1: kitchen done is not closed (P0-1, P1-1, P1-2, P1-5, P2-4, P3-6)', () => {
  const TODAY = () => new Date().toISOString().slice(0, 10); // the business is on UTC
  const dineIn = (overrides: Record<string, unknown> = {}) =>
    seedOrder({
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: 'T1',
      // A kitchen-done order carries when the kitchen was done.
      ...(overrides.status === 'serving' && {
        timestamps: {
          placedAt: '2026-10-01T00:00:00.000Z',
          servingAt: '2026-10-01T00:20:00.000Z',
        },
      }),
      ...overrides,
    });
  const seated = (orderId = 'o-1', extra: Record<string, unknown> = {}) => ({
    id: 't-1',
    businessId: 'r-1',
    tableNumber: 'T1',
    status: 'occupied',
    currentSession: { orderId, orderNumber: 'ORD-1', startedAt: 'x' },
    ...extra,
  });
  const freeTable = (id: string, status = 'available') => ({
    id,
    businessId: 'r-1',
    tableNumber: id.toUpperCase(),
    status,
    currentSession: null,
  });
  const sessionEnded = () =>
    (emitTableUpdated as jest.Mock).mock.calls.filter(
      (c) => c[4] === 'session_ended',
    );
  beforeEach(() => (emitTableUpdated as jest.Mock).mockClear());

  it('KDS Complete (`serving`) on an unpaid dine-in: food out, table held, bill open', async () => {
    const { service, db, order } = setup({
      orders: [dineIn({ items: [item('i-1', 50, 'ready'), item('i-2')] })],
      tables: [seated()],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'serving' } as never,
      STAFF,
    );
    expect(order().status).toBe('serving');
    expect(order().items.map((i: { status: string }) => i.status)).toEqual([
      'served',
      'served',
    ]);
    expect(order().timestamps.servingAt).toEqual(expect.any(String));
    expect(order().actualCompletionTime).toBeUndefined();
    expect(db.tables[0].status).toBe('occupied');
    expect(sessionEnded()).toHaveLength(0);
  });

  it('an older KDS sending `completed` on an unpaid order gets kitchen done, not a close', async () => {
    const { service, db, order } = setup({
      orders: [dineIn({ status: 'preparing' })],
      tables: [seated()],
    });
    const res = await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    expect(res.order?.status).toBe('serving');
    expect(order().status).toBe('serving');
    expect(db.tables[0].status).toBe('occupied');
    // The trail says what was asked for.
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.status_serving',
      details: { requested: 'completed' },
    });
  });

  it('closing a kitchen-done unpaid order: 409 ORDER_UNPAID; closeUnpaid needs a manager', async () => {
    const { service, db, order } = setup({
      orders: [dineIn({ status: 'serving' })],
      tables: [seated()],
    });
    const unpaid = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'completed' } as never,
        STAFF,
      )
      .catch((e: unknown) => e);
    expect(unpaid).toBeInstanceOf(ConflictException);
    expect((unpaid as ConflictException).getResponse()).toMatchObject({
      code: 'ORDER_UNPAID',
    });
    const staff = await service
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'completed', closeUnpaid: true } as never,
        STAFF,
      )
      .catch((e: unknown) => e);
    expect(staff).toBeInstanceOf(ForbiddenException);
    expect((staff as ForbiddenException).getResponse()).toMatchObject({
      code: 'ORDER_CLOSE_UNPAID_REQUIRES_MANAGER',
    });
    expect(order().status).toBe('serving');
    expect(db.tables[0].status).toBe('occupied');

    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-2',
      { status: 'completed', closeUnpaid: true } as never,
      MANAGER,
    );
    expect(order().status).toBe('completed');
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.status_completed',
      details: { closedUnpaid: true, balanceDue: 100 },
    });
    expect(db.tables[0].status).toBe('available');
    // Money untouched: still owed, still unpaid.
    expect(order().paymentStatus).toBe('pending');
  });

  it('paying a kitchen-done order in full closes it; the table waits for staff to clear it (CQ-23, PD-14)', async () => {
    const { service, payments, db, order } = setup({
      orders: [dineIn({ status: 'serving' })],
      tables: [seated()],
    });
    await payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      idempotencyKey: 'pay-all',
    } as never);
    expect(order()).toMatchObject({ paymentStatus: 'paid', status: 'serving' });
    // The money-changed event (emitted after the payment commits).
    await service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(order().status).toBe('completed');
    expect(order().auditTrail.at(-1)).toMatchObject({
      performedBy: 'system',
      details: { trigger: 'settled' },
    });
    // PD-14: never freed by itself; the floor shows "Paid · Clear table".
    expect(db.tables[0].status).toBe('occupied');
    expect(sessionEnded()).toEqual([]);
  });

  it('a part payment, or a paid order still cooking, stays open', async () => {
    const part = setup({
      orders: [dineIn({ status: 'serving' })],
      tables: [seated()],
      payments: [paidCash(40)],
    });
    part.order().paymentStatus = 'partial';
    part.order().balanceDue = 60;
    await part.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(part.order().status).toBe('serving');

    const cooking = setup({
      orders: [
        dineIn({ status: 'preparing', paymentStatus: 'paid', balanceDue: 0 }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await cooking.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(cooking.order().status).toBe('preparing');
    expect(cooking.db.tables[0].status).toBe('occupied');
  });

  it('kitchen done on a takeaway order already paid closes it at once', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          status: 'preparing',
          orderType: 'takeaway',
          paymentStatus: 'paid',
          balanceDue: 0,
        }),
      ],
      payments: [paidCash(100)],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'serving' } as never,
      STAFF,
    );
    expect(order().status).toBe('completed');
    expect(order().timestamps).toMatchObject({
      servingAt: expect.any(String),
      completedAt: expect.any(String),
    });
  });

  it('kitchen done on a dine-in order prepaid at the table: served, the table stays until staff close it', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn({ status: 'preparing', paymentStatus: 'paid', balanceDue: 0 }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'serving' } as never,
      STAFF,
    );
    // The party has just been served and is eating.
    expect(order().status).toBe('serving');
    expect(order().timestamps.servingAt).toEqual(expect.any(String));
    expect(order().timestamps.completedAt).toBeUndefined();
    expect(db.tables[0].status).toBe('occupied');
    expect(sessionEnded()).toHaveLength(0);
    // The settle-close and the sweep leave it open too (paid before kitchen done).
    db.orders[0].invoicedAt = new Date('2026-10-01T00:05:00.000Z');
    await service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'settlement',
    });
    expect(order().status).toBe('serving');
    expect(db.tables[0].status).toBe('occupied');
    // Staff close it: settled, so STAFF may, and the table frees.
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    expect(order().status).toBe('completed');
    expect(db.tables[0].status).toBe('available');
  });

  it('a prepaid dine-in order left open closes once its party has left the table', async () => {
    const { service, order } = setup({
      orders: [
        dineIn({
          status: 'serving',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:05:00.000Z'),
        }),
      ],
      // Staff ended the session: no current session on the table.
      tables: [{ ...seated(), status: 'available', currentSession: null }],
      payments: [paidCash(100)],
    });
    await service.closeSettledAfterSessionEnd({
      businessId: 'r-1',
      tableId: 't-1',
      status: 'available',
      reason: 'session_ended',
    } as never);
    expect(order().status).toBe('completed');
  });

  it('a close never marks a line the kitchen did not make as served (P2-4)', async () => {
    const { service, order } = setup({
      orders: [
        dineIn({
          paymentStatus: 'paid',
          balanceDue: 0,
          items: [item('i-1', 50, 'pending'), item('i-2', 50, 'ready')],
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    expect(order().status).toBe('completed');
    expect(order().items.map((i: { status: string }) => i.status)).toEqual([
      'pending',
      'served',
    ]);
  });

  it('a freed table under a booking later today goes back to reserved (P1-1)', async () => {
    const { service, db } = setup({
      orders: [dineIn({ paymentStatus: 'paid', balanceDue: 0 })],
      tables: [seated()],
      payments: [paidCash(100)],
      reservations: [
        {
          id: 'res-1',
          businessId: 'r-1',
          tableId: 't-1',
          reservationDate: TODAY(),
          reservationTime: '23:59',
          status: 'confirmed',
        },
      ],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    expect(db.tables[0].status).toBe('reserved');
    expect(sessionEnded()[0][3]).toBe('reserved');
  });

  it('closing one round leaves the table to the other open round, and the session follows it', async () => {
    const { service, db } = setup({
      orders: [
        dineIn({ paymentStatus: 'paid', balanceDue: 0 }),
        dineIn({ id: 'o-2', orderNumber: 'ORD-2', status: 'serving' }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      orderId: 'o-2',
      orderNumber: 'ORD-2',
    });
  });

  it('a move leaves the source occupied while another unpaid order is on it (P1-2)', async () => {
    const { service, db, order } = setup({
      orders: [dineIn(), dineIn({ id: 'o-2', orderNumber: 'ORD-2' })],
      tables: [seated(), freeTable('t-2')],
    });
    (service as any).tableService.findByIdOrFail = jest.fn(async () => ({
      id: 't-2',
      tableNumber: 'T2',
      status: 'available',
    }));
    await service.transferOrder('r-1', 'o-1', 'u-1', {
      targetTableId: 't-2',
    } as never);
    expect(order().tableId).toBe('t-2');
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: { orderId: 'o-2' },
    });
    expect(db.tables[1]).toMatchObject({
      status: 'occupied',
      currentSession: { orderId: 'o-1' },
    });
    expect(sessionEnded()).toHaveLength(0);
  });

  it('a move of the only order frees the source (reserved under a booking)', async () => {
    const { service, db } = setup({
      orders: [dineIn()],
      tables: [seated(), freeTable('t-2')],
      reservations: [
        {
          id: 'res-1',
          businessId: 'r-1',
          tableId: 't-1',
          reservationDate: TODAY(),
          reservationTime: '23:59',
          status: 'confirmed',
        },
      ],
    });
    (service as any).tableService.findByIdOrFail = jest.fn(async () => ({
      id: 't-2',
      tableNumber: 'T2',
      status: 'available',
    }));
    await service.transferOrder('r-1', 'o-1', 'u-1', {
      targetTableId: 't-2',
    } as never);
    expect(db.tables[0].status).toBe('reserved');
    expect(db.tables[1].status).toBe('occupied');
  });

  it('merging two rounds on one table keeps the table, the session moves to the target (P1-2)', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn(),
        dineIn({ id: 'o-2', orderNumber: 'ORD-2', items: [item('i-9')] }),
      ],
      tables: [seated('o-2')],
    });
    await service.mergeOrders('r-1', 'o-1', 'u-1', {
      sourceOrderId: 'o-2',
    } as never);
    expect(order('o-2').status).toBe('cancelled');
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: { orderId: 'o-1' },
    });
    expect(sessionEnded()).toHaveLength(0);
  });

  it('merging in an order from another table frees that table', async () => {
    const { service, db } = setup({
      orders: [
        dineIn(),
        dineIn({
          id: 'o-2',
          orderNumber: 'ORD-2',
          tableId: 't-2',
          items: [item('i-9')],
        }),
      ],
      tables: [seated(), { ...seated('o-2'), id: 't-2' }],
    });
    await service.mergeOrders('r-1', 'o-1', 'u-1', {
      sourceOrderId: 'o-2',
    } as never);
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[1].status).toBe('available');
  });

  it('recalling a closed order re-seats its free table; closing it again frees it (P1-5)', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn({
          status: 'completed',
          paymentStatus: 'paid',
          balanceDue: 0,
          actualCompletionTime: new Date(),
        }),
      ],
      tables: [freeTable('t-1')],
      payments: [paidCash(100)],
    });
    await service.recallOrder('r-1', 'o-1', 'u-1', { source: 'kds' }, MANAGER);
    expect(order().status).toBe('ready');
    expect(order().timestamps.recallTable).toBe('reseated');
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: { orderId: 'o-1' },
    });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(db.tables[0].status).toBe('available');
  });

  it('an invoiced order never changes: a recalled paid order refuses new items, quantity, void and discount (GST)', async () => {
    const { service, order } = setup({
      orders: [
        dineIn({
          status: 'completed',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoiceNumber: 'INV-0042',
          invoicedAt: new Date('2026-10-01T00:30:00.000Z'),
          actualCompletionTime: new Date(),
        }),
      ],
      tables: [freeTable('t-1')],
      payments: [paidCash(100)],
    });
    await service.recallOrder('r-1', 'o-1', 'u-1', { source: 'kds' }, MANAGER);
    expect(order().status).toBe('ready');
    const pricing = structuredClone(order().pricing);
    const items = structuredClone(order().items);
    const refused = { response: { code: 'ORDER_INVOICE_ISSUED' } };
    // Even a manager (the old paid-order edit path) is refused.
    await expect(addOne(service, MANAGER)).rejects.toMatchObject(refused);
    await expect(
      service.updateItemQuantity(
        'r-1',
        'o-1',
        'u-1',
        { itemId: 'i-1', quantity: 3 } as never,
        MANAGER,
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'fixed', value: 10, reason: 'regular' } as never,
        MANAGER,
      ),
    ).rejects.toMatchObject(refused);
    // The issued invoice's lines and totals are untouched.
    expect(order().pricing).toEqual(pricing);
    expect(order().items).toEqual(items);
  });

  it('a zero-total order stamped invoicedAt (its only line voided) is not an issued invoice: the right dish can still be added', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          status: 'active',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:10:00.000Z'),
          items: [item('i-1', 0, 'cancelled')],
          pricing: {
            subtotal: 0,
            taxRate: 0,
            taxAmount: 0,
            discountAmount: 0,
            serviceCharge: 0,
            total: 0,
          },
        }),
      ],
    });
    // (A zero-total "paid" order still takes the existing paid-order manager rule.)
    await addOne(service, MANAGER);
    expect(
      order().items.filter((i: { status: string }) => i.status !== 'cancelled'),
    ).toHaveLength(1);
  });

  it('a paid but not yet invoiced order still takes a manager edit; an invoiced open order refuses a round', async () => {
    const notInvoiced = setup({
      orders: [dineIn({ paymentStatus: 'paid', balanceDue: 0 })],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await expect(addOne(notInvoiced.service, MANAGER)).resolves.toBeDefined();

    const invoiced = setup({
      orders: [
        dineIn({
          paymentStatus: 'paid',
          balanceDue: 0,
          invoiceNumber: 'INV-0043',
          invoicedAt: new Date('2026-10-01T00:10:00.000Z'),
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    const err = await addOne(invoiced.service, MANAGER).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'ORDER_INVOICE_ISSUED',
      details: { invoiceNumber: 'INV-0043' },
    });
    expect(invoiced.order().items).toHaveLength(2);
  });

  it('a recall finding its table taken leaves it to the new party', async () => {
    const other = { orderId: 'o-9', orderNumber: 'ORD-9', startedAt: 'y' };
    const { service, db, order } = setup({
      orders: [
        dineIn({
          status: 'completed',
          paymentStatus: 'paid',
          balanceDue: 0,
          actualCompletionTime: new Date(),
        }),
      ],
      tables: [{ ...seated('o-9'), currentSession: other }],
      payments: [paidCash(100)],
    });
    await service.recallOrder('r-1', 'o-1', 'u-1', {}, MANAGER);
    expect(order().timestamps.recallTable).toBe('shared');
    expect(db.tables[0].currentSession).toEqual(other);
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'completed' } as never,
      MANAGER,
    );
    expect(db.tables[0]).toMatchObject({
      status: 'occupied',
      currentSession: other,
    });
  });

  it('the kitchen recalls a served (kitchen-done) order too, back to ready', async () => {
    const { service, order } = setup({
      orders: [
        dineIn({
          status: 'serving',
          timestamps: { servingAt: new Date().toISOString() },
          items: [item('i-1', 50, 'served'), item('i-2', 50, 'served')],
        }),
      ],
      tables: [seated()],
    });
    await service.recallOrder('r-1', 'o-1', 'u-1', { source: 'kds' }, MANAGER);
    expect(order().status).toBe('ready');
    expect(order().items.map((i: { status: string }) => i.status)).toEqual([
      'ready',
      'ready',
    ]);
    // Never closed, so it can still be cancelled or closed as usual.
    expect(order().timestamps.recalledAt).toBeUndefined();
  });

  it('closeWhenSettled resolves the order from a payment id (tenant-scoped)', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn({
          status: 'serving',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:30:00.000Z'),
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100, { id: 'p-full' })],
    });
    // Another business can't name it.
    await service.closeWhenSettled({
      businessId: 'r-2',
      orderId: null,
      cause: 'payment',
      paymentId: 'p-full',
    });
    expect(order().status).toBe('serving');
    await service.closeWhenSettled({
      businessId: 'r-1',
      orderId: null,
      cause: 'payment',
      paymentId: 'p-full',
    });
    expect(order().status).toBe('completed');
    // CQ-23 (PD-14): staff clear the table.
    expect(db.tables[0].status).toBe('occupied');
  });

  it('the settle-close re-checks under the lock: a round added meanwhile wins', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn({
          status: 'serving',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:30:00.000Z'),
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    // Between the cheap read and the lock another till sends a round.
    db.onLock('orders', () => {
      const row = db.orders.find((o) => o.id === 'o-1')!;
      row.status = 'preparing';
      row.balanceDue = 50;
      row.pricing = { ...row.pricing, total: 150 };
    });
    await service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(order().status).toBe('preparing');
    expect(db.tables[0].status).toBe('occupied');
  });

  it('the settle-close never throws (best effort; the sweep retries)', async () => {
    const { service } = setup({
      orders: [
        dineIn({ status: 'serving', paymentStatus: 'paid', balanceDue: 0 }),
      ],
      payments: [paidCash(100)],
    });
    jest
      .spyOn(service, 'updateOrderStatus')
      .mockRejectedValueOnce(new Error('lock timeout'));
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await expect(
      service.closeWhenSettled({
        businessId: 'r-1',
        orderId: 'o-1',
        cause: 'payment',
      }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('the settle-close earns loyalty and emits order.completed, as a close does', async () => {
    const { service, loyalty, events } = setup({
      orders: [
        dineIn({
          status: 'serving',
          paymentStatus: 'paid',
          balanceDue: 0,
          customerId: 'c-1',
          invoicedAt: new Date('2026-10-01T00:30:00.000Z'),
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(loyalty.earnOnCompletionTx).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledWith(
      'order.completed',
      expect.anything(),
    );
  });

  it('serving the last line of a paid takeaway order closes it (item taps, not only the KDS Complete)', async () => {
    const { service, order } = setup({
      orders: [
        seedOrder({
          status: 'ready',
          orderType: 'takeaway',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:05:00.000Z'),
          items: [item('i-1', 50, 'served'), item('i-2', 50, 'ready')],
        }),
      ],
      payments: [paidCash(100)],
    });
    await service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-2', 'served');
    expect(order().status).toBe('completed');
  });

  it('serving the last line of a dine-in order prepaid at the table keeps it open on its table', async () => {
    const { service, db, order } = setup({
      orders: [
        dineIn({
          status: 'ready',
          paymentStatus: 'paid',
          balanceDue: 0,
          invoicedAt: new Date('2026-10-01T00:05:00.000Z'),
          items: [item('i-1', 50, 'served'), item('i-2', 50, 'ready')],
        }),
      ],
      tables: [seated()],
      payments: [paidCash(100)],
    });
    await service.updateItemStatus('r-1', 'o-1', 'u-1', 'i-2', 'served');
    expect(order().status).toBe('serving');
    expect(db.tables[0].status).toBe('occupied');
  });

  it('a bill an earlier party left open neither holds the table nor frees it later (P1-4 confirmUnpaid)', async () => {
    const started = new Date();
    const before = new Date(started.getTime() - 3_600_000);
    const { service, db, order } = setup({
      orders: [
        // The previous party's bill, left unpaid when a manager ended their session.
        dineIn({
          id: 'o-old',
          orderNumber: 'ORD-OLD',
          status: 'serving',
          createdAt: before,
        }),
        // The party seated now, paid.
        dineIn({
          id: 'o-new',
          orderNumber: 'ORD-NEW',
          paymentStatus: 'paid',
          balanceDue: 0,
          createdAt: new Date(started.getTime() + 1000),
        }),
      ],
      tables: [
        {
          ...seated('o-new'),
          currentSession: {
            orderId: 'o-new',
            orderNumber: 'ORD-NEW',
            startedAt: started.toISOString(),
          },
        },
      ],
      payments: [paidCash(100, { orderId: 'o-new' })],
    });
    await service.updateOrderStatus(
      'r-1',
      'o-new',
      'u-1',
      { status: 'completed' } as never,
      STAFF,
    );
    // The old bill doesn't keep the table: the party left, it frees.
    expect(db.tables[0].status).toBe('available');
    // A third party sits down (no order yet); the old bill is closed later.
    db.tables[0].status = 'occupied';
    db.tables[0].currentSession = {
      startedAt: new Date(started.getTime() + 60_000).toISOString(),
    };
    await service.updateOrderStatus(
      'r-1',
      'o-old',
      'u-2',
      { status: 'completed', closeUnpaid: true } as never,
      MANAGER,
    );
    expect(order('o-old').status).toBe('completed');
    // Their table is left alone.
    expect(db.tables[0].status).toBe('occupied');
  });

  it('recalling a served order: outside the window, or with no serve time, is refused', async () => {
    const late = setup({
      orders: [
        dineIn({
          status: 'serving',
          timestamps: {
            servingAt: new Date(Date.now() - 3_600_000).toISOString(),
          },
        }),
      ],
    });
    await expect(
      late.service.recallOrder('r-1', 'o-1', 'u-1', { source: 'kds' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'ORDER_RECALL_WINDOW_PASSED' },
    });
    const unknown = setup({
      orders: [dineIn({ status: 'serving', timestamps: {} })],
    });
    await expect(
      unknown.service.recallOrder(
        'r-1',
        'o-1',
        'u-1',
        { source: 'kds' },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'ORDER_RECALL_NOT_ALLOWED' } });
  });

  it('by-table lists every open bill, not only `active` (P3-6)', async () => {
    const { service } = setup({
      orders: [
        dineIn({ status: 'preparing' }),
        dineIn({ id: 'o-2', orderNumber: 'ORD-2', status: 'serving' }),
        dineIn({
          id: 'o-3',
          orderNumber: 'ORD-3',
          status: 'completed',
          balanceDue: 0,
          createdAt: new Date(),
        }),
        dineIn({
          id: 'o-4',
          orderNumber: 'ORD-4',
          status: 'completed',
          balanceDue: 50,
          createdAt: new Date(),
        }),
        dineIn({ id: 'o-5', orderNumber: 'ORD-5', status: 'cancelled' }),
      ],
    });
    (service as any).prisma.order.findMany = jest.fn(
      (service as any).prisma.order.findMany,
    );
    const { orders } = await service.getOrdersByTable('r-1', 't-1');
    expect(orders.map((o: { id: string }) => o.id).sort()).toEqual([
      'o-1',
      'o-2',
      'o-4',
    ]);
  });
});

describe('QA-5: the order follows its delivery', () => {
  const deliveryOrder = (overrides: Record<string, unknown> = {}) =>
    seedOrder({ orderType: 'delivery', orderSource: 'online', ...overrides });
  /** The order's delivery row, as `OrderService.deliveryUnderWay` reads it. */
  const withDelivery = (
    s: ReturnType<typeof setup>,
    row: { status: string; resolution?: string | null },
  ) => {
    s.db.client.delivery = {
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve(
          where.orderId === 'o-1' && where.businessId === 'r-1'
            ? { resolution: null, ...row }
            : null,
        ),
      ),
    };
    return s;
  };

  it('picked up = kitchen done: serving, every live line served, audited as system', async () => {
    const s = withDelivery(setup({ orders: [deliveryOrder()] }), {
      status: 'picked_up',
    });
    await s.service.updateOrderStatus(
      'r-1',
      'o-1',
      '',
      { status: 'serving' } as never,
      undefined,
      { deliveryMove: 'picked_up' },
    );
    expect(s.order().status).toBe('serving');
    expect(s.order().items.every((i: any) => i.status === 'served')).toBe(true);
    expect(s.order().auditTrail.at(-1)).toMatchObject({
      performedBy: 'system',
      details: { trigger: 'delivery_picked_up' },
    });
  });

  it('a prepaid delivery stays open while the rider has it, and delivered closes it', async () => {
    const s = withDelivery(
      setup({
        orders: [deliveryOrder({ paymentStatus: 'paid', balanceDue: 0 })],
        payments: [paidCash(100)],
      }),
      { status: 'in_transit' },
    );
    // Kitchen done on a settled order would close it; not while held.
    await s.service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'serving',
    } as never);
    expect(s.order().status).toBe('serving');
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(s.order().status).toBe('serving');

    withDelivery(s, { status: 'delivered' });
    await s.service.updateOrderStatus(
      'r-1',
      'o-1',
      '',
      { status: 'completed' } as never,
      undefined,
      { deliveryMove: 'delivered' },
    );
    expect(s.order().status).toBe('completed');
    expect(s.order().auditTrail.at(-1)).toMatchObject({
      performedBy: 'system',
      details: { trigger: 'delivery_delivered' },
    });
  });

  it('a failed delivery nobody decided holds a settled order; pickup releases it', async () => {
    const s = withDelivery(
      setup({
        orders: [
          deliveryOrder({
            status: 'serving',
            paymentStatus: 'paid',
            balanceDue: 0,
          }),
        ],
        payments: [paidCash(100)],
      }),
      { status: 'failed' },
    );
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'settlement',
    });
    expect(s.order().status).toBe('serving');
    withDelivery(s, { status: 'failed', resolution: 'pickup' });
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'settlement',
    });
    expect(s.order().status).toBe('completed');
  });

  it('delivered with money due: kitchen done (on the till), then its payment closes it', async () => {
    const s = withDelivery(setup({ orders: [deliveryOrder()] }), {
      status: 'delivered',
    });
    await s.service.updateOrderStatus(
      'r-1',
      'o-1',
      '',
      { status: 'completed' } as never,
      undefined,
      { deliveryMove: 'delivered' },
    );
    expect(s.order().status).toBe('serving');
    // Delivered again (a resend) on a kitchen-done unpaid order: no-op, no 409.
    await expect(
      s.service.updateOrderStatus(
        'r-1',
        'o-1',
        '',
        { status: 'completed' } as never,
        undefined,
        { deliveryMove: 'delivered' },
      ),
    ).resolves.toBeDefined();
    expect(s.order().status).toBe('serving');
    await s.payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'card',
      idempotencyKey: 'till-pay',
    } as never);
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(s.order().status).toBe('completed');
  });

  it('no move for an order not accepted, cancelled or already closed', async () => {
    for (const status of ['pending_approval', 'cancelled', 'completed']) {
      const s = withDelivery(setup({ orders: [deliveryOrder({ status })] }), {
        status: 'picked_up',
      });
      await s.service.updateOrderStatus(
        'r-1',
        'o-1',
        '',
        { status: 'serving' } as never,
        undefined,
        { deliveryMove: 'picked_up' },
      );
      expect([status, s.order().status]).toEqual([status, status]);
    }
  });
});

describe('ORD-1: counter and service orders (no kitchen, direct flow)', () => {
  const create = (
    s: ReturnType<typeof setup>,
    orderType: string,
    options?: { orderSource: string },
  ) =>
    s.service.createOrder(
      'r-1',
      'u-1',
      'Asha',
      {
        orderType,
        items: [
          { menuItemId: 'm-1', name: 'Item', quantity: 2, basePrice: 50 },
        ],
      } as never,
      {},
      options as never,
    );
  /** A service order comes from appointment checkout. */
  const sourceFor = (orderType: string) =>
    orderType === 'service' ? { orderSource: 'appointment' } : undefined;

  it.each(['counter', 'service'])(
    '%s: a kitchen item is stamped ready to serve and the order stays active (never `ready`)',
    async (orderType) => {
      // ORD-3: an open counter order exists only outside food businesses.
      const s = setup({ orders: [], businessType: 'retail' });
      const { order } = await create(s, orderType, sourceFor(orderType));
      const row = s.order(order.id);
      expect(row.orderType).toBe(orderType);
      expect(row.status).toBe('active');
      expect(
        (row.items as any[]).map((i) => [i.status, i.readyToServe]),
      ).toEqual([['ready', true]]);
      expect(row.pricing.subtotal).toBe(100);
    },
  );

  it('ORD-3: a food business refuses an open counter order (instant sale only)', async () => {
    const s = setup({ orders: [] });
    await expect(create(s, 'counter')).rejects.toMatchObject({
      response: { code: 'COUNTER_SALE_NEEDS_PAYMENT' },
    });
  });

  it('the service charge: service keeps it (as dine-in did), counter has none', async () => {
    const s = setup({ orders: [], businessType: 'retail' });
    const service = (await create(s, 'service', sourceFor('service'))).order;
    const dine = (await create(s, 'dine_in')).order;
    const counter = (await create(s, 'counter')).order;
    expect(s.order(service.id).pricing.serviceCharge).toBe(10);
    expect(s.order(service.id).pricing).toEqual(s.order(dine.id).pricing);
    expect(s.order(counter.id).pricing.serviceCharge).toBe(0);
  });

  it('a takeaway create is unchanged: kitchen lines pending', async () => {
    const s = setup({ orders: [] });
    const { order } = await create(s, 'takeaway');
    expect(
      (s.order(order.id).items as any[]).map((i) => [
        i.status,
        i.readyToServe ?? false,
      ]),
    ).toEqual([['pending', false]]);
  });

  it('no KOT for a service order', async () => {
    const s = setup({ orders: [] });
    const { order } = await create(s, 'service', sourceFor('service'));
    await expect(s.service.printKot('r-1', order.id, 'u-1')).rejects.toThrow(
      'Nothing on this order goes to the kitchen.',
    );
  });

  it('add-items on a service order: new lines skip the kitchen, the order stays active', async () => {
    const s = setup({
      orders: [
        seedOrder({
          orderType: 'service',
          items: [{ ...item('i-1'), status: 'ready', readyToServe: true }],
        }),
      ],
    });
    await addOne(s.service, MANAGER);
    const lines = s.order().items as any[];
    expect(lines.at(-1)).toMatchObject({ status: 'ready', readyToServe: true });
    expect(s.order().status).toBe('active');
  });

  it.each(['preparing', 'ready', 'serving'])(
    'refuses %s on a direct order (active → completed only)',
    async (status) => {
      const s = setup({
        orders: [seedOrder({ orderType: 'counter', balanceDue: 0 })],
        payments: [paidCash(100)],
      });
      await expect(
        s.service.updateOrderStatus('r-1', 'o-1', 'u-1', {
          status,
        } as never),
      ).rejects.toThrow(`Cannot transition order from 'active' to '${status}'`);
    },
  );

  it('a close with money due is refused (no kitchen-done fallback to serving)', async () => {
    const s = setup({ orders: [seedOrder({ orderType: 'service' })] });
    await expect(
      s.service.updateOrderStatus('r-1', 'o-1', 'u-1', {
        status: 'completed',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'ORDER_UNPAID' } });
    expect(s.order().status).toBe('active');
  });

  it('a takeaway close with money due still means kitchen done (unchanged)', async () => {
    const s = setup({ orders: [seedOrder({ orderType: 'takeaway' })] });
    await s.service.updateOrderStatus('r-1', 'o-1', 'u-1', {
      status: 'completed',
    } as never);
    expect(s.order().status).toBe('serving');
  });

  it('paid in full, a service order closes from active on the money event', async () => {
    const s = setup({
      orders: [
        seedOrder({
          orderType: 'service',
          items: [
            { ...item('i-1'), status: 'ready', readyToServe: true },
            { ...item('i-2'), status: 'ready', readyToServe: true },
          ],
        }),
      ],
    });
    await s.payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      idempotencyKey: 'pay-svc',
    } as never);
    expect(s.order()).toMatchObject({
      paymentStatus: 'paid',
      status: 'active',
    });
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(s.order().status).toBe('completed');
    expect((s.order().items as any[]).map((i) => i.status)).toEqual([
      'served',
      'served',
    ]);
  });

  it('refuses a `service` order from a body (only appointment checkout files one)', async () => {
    const s = setup({ orders: [] });
    await expect(create(s, 'service')).rejects.toThrow(
      'Service orders are created by checking out an appointment.',
    );
    expect(s.created).toHaveLength(0);
  });

  it('refuses to merge across flows (kitchen into counter and back)', async () => {
    for (const [target, source] of [
      ['counter', 'takeaway'],
      ['takeaway', 'counter'],
    ]) {
      const s = setup({
        orders: [
          seedOrder({ orderType: target }),
          seedOrder({ id: 'o-2', orderNumber: 'ORD-2', orderType: source }),
        ],
      });
      await expect(
        s.service.mergeOrders('r-1', 'o-1', 'u-1', {
          sourceOrderId: 'o-2',
        } as never),
      ).rejects.toThrow(/one goes through the kitchen/);
      expect(s.db.orders.find((o) => o.id === 'o-2').status).toBe('active');
    }
  });

  it('an offline replay of a kitchen state on a direct order is a no-op, as the reducer', async () => {
    const s = setup({ orders: [seedOrder({ orderType: 'counter' })] });
    const offline = {
      commandId: 'cmd-1',
      kind: 'order.status',
      deviceId: 'd-1',
      seq: 1,
      hash: 'h',
      prevHash: 'p',
      capturedAt: new Date(),
      grantId: 'g-1',
      online: false,
      actor: { userId: 'u-1', name: 'Asha', role: 'manager' },
      menuRevision: 1,
      fields: {},
      notes: {},
      flags: new Set<string>(),
      noop: false,
      commit: jest.fn().mockResolvedValue(undefined),
    };
    await s.service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'serving' } as never,
      MANAGER,
      { offline: offline as never },
    );
    expect(offline.noop).toBe(true);
    expect(s.order().status).toBe('active');
  });

  it('CQ-23 (PD-14): a paid takeaway with no kitchen screen closes on its payment (with one it waits: settle-close-facts.spec)', async () => {
    const s = setup({
      orders: [seedOrder({ orderType: 'takeaway' })],
    });
    await s.payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      idempotencyKey: 'pay-ta',
    } as never);
    await s.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
    expect(s.order().status).toBe('completed');
  });
});

describe('CQ-23 (PD-14): a paid takeaway closes once the kitchen is done', () => {
  const takeaway = (overrides: Record<string, unknown> = {}) =>
    seedOrder({ orderType: 'takeaway', tableId: null, ...overrides });
  const payAll = async (t: ReturnType<typeof setup>, key = 'pay-all') => {
    await t.payments.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      idempotencyKey: key,
    } as never);
    await t.service.closeWhenSettled({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'payment',
    });
  };

  it('with no kitchen screen it closes as it is paid, audited as the settle-close', async () => {
    const t = setup({ orders: [takeaway()] });
    await payAll(t);
    expect(t.order()).toMatchObject({ paymentStatus: 'paid', status: 'completed' });
    expect(t.order().auditTrail.at(-1)).toMatchObject({
      performedBy: 'system',
      details: { trigger: 'settled' },
    });
  });

  it('is idempotent: a second settle-close (the sweep, a late event) changes nothing', async () => {
    const t = setup({ orders: [takeaway()] });
    await payAll(t);
    const trail = t.order().auditTrail.length;
    await t.service.closeWhenSettled({ businessId: 'r-1', orderId: 'o-1', cause: 'settlement' });
    expect(t.order().status).toBe('completed');
    expect(t.order().auditTrail).toHaveLength(trail);
  });

  it('earns loyalty once, on the close, for a customer order', async () => {
    const t = setup({ orders: [takeaway({ customerId: 'c-1' })] });
    await payAll(t);
    await t.service.closeWhenSettled({ businessId: 'r-1', orderId: 'o-1', cause: 'settlement' });
    expect(t.loyalty.earnOnCompletionTx).toHaveBeenCalledTimes(1);
  });

  it('a kitchen-done (`ready`) paid takeaway closes even with a kitchen screen', async () => {
    const t = setup({
      orders: [takeaway({ status: 'ready', items: [item('i-1', 50, 'ready'), item('i-2', 50, 'ready')] })],
    });
    t.db.restaurants[0].enabledFeatures = ['kds'];
    await payAll(t);
    expect(t.order().status).toBe('completed');
  });

  it('never closes with money due (#234: paid AND kitchen done)', async () => {
    const t = setup({ orders: [takeaway({ status: 'ready', items: [item('i-1', 50, 'ready')] })] });
    await t.service.closeWhenSettled({ businessId: 'r-1', orderId: 'o-1', cause: 'payment' });
    expect(t.order().status).toBe('ready');
  });

  it('a paid table order is not closed by the payment while the kitchen cooks', async () => {
    const t = setup({
      orders: [seedOrder({ orderType: 'dine_in', tableId: 't-1', tableNumber: 'T1' })],
      tables: [
        {
          id: 't-1',
          businessId: 'r-1',
          tableNumber: 'T1',
          status: 'occupied',
          currentSession: { orderId: 'o-1', startedAt: 'x' },
        },
      ],
    });
    await payAll(t);
    expect(t.order().status).toBe('active');
    expect(t.db.tables[0].status).toBe('occupied');
  });
});
