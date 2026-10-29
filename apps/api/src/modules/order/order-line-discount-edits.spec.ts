/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- jest mocks and fake-db rows are untyped */
// RX-20: edits to an open bill with line discounts and a salesperson, on
// the in-memory money db (the order-money.spec.ts harness): the STAFF cap
// after the sale is rung up, a fixed line discount on a quantity change,
// the salesperson's commission following the lines, and re-prices taking
// the coupon off the net subtotal.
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
import type { OrderItem } from './interfaces';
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
    tables: seed.tables ?? [],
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

// ── RX-20: edits to a bill with line discounts and a salesperson ─────────

const discounted = (
  id: string,
  totalPrice: number,
  lineDiscount: { type: 'percentage' | 'fixed'; value: number },
  extra: Record<string, unknown> = {},
) => ({
  ...item(id, totalPrice),
  lineDiscount: { ...lineDiscount, amount: 0 },
  ...extra,
});

/** A tax-context order (re-priced by `priceOrder`), its lines as given. */
const lineOrder = (items: any[], extra: Record<string, unknown> = {}) =>
  seedOrder({
    items,
    pricing: {
      subtotal: 0,
      taxRate: 0,
      taxAmount: 0,
      discountAmount: 0,
      serviceCharge: 0,
      total: 0,
      taxContext: { mode: 'flat' },
    },
    createdAt: new Date('2026-10-25T09:00:00.000Z'),
    ...extra,
  });

function withCommission(db: FakeMoneyDb) {
  const rows: any[] = [];
  db.client.staffCommission = {
    count: jest.fn().mockResolvedValue(0),
    deleteMany: jest.fn(async () => {
      const n = rows.length;
      rows.length = 0;
      return { count: n };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      rows.push(...data);
      return { count: data.length };
    }),
  };
  db.client.commissionCategoryRate = {
    findMany: jest.fn().mockResolvedValue([]),
  };
  db.client.businessUser = {
    findMany: jest.fn(async ({ where }: any) =>
      [
        {
          id: 'bu-priya',
          userId: 'u-priya',
          commissionType: 'percentage',
          commissionValue: 10,
        },
      ].filter((m) => where.userId.in.includes(m.userId)),
    ),
  };
  return rows;
}

describe('RX-20: the STAFF cap holds after the sale is rung up', () => {
  it('a bill discount added later is judged with the line discounts (20% line + 20% bill = 28%)', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          discounted('i-1', 50, { type: 'percentage', value: 20 }),
          item('i-2', 50),
        ]),
      ],
    });
    await expect(
      service.applyDiscount(
        'r-1',
        'o-1',
        'u-1',
        { type: 'percentage', value: 20 } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(order().pricing.discountAmount).toBe(0);
    // A manager may.
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'percentage', value: 20 } as never,
      MANAGER,
    );
    // 20% of the ₹90 net (₹100 less the ₹10 line discount).
    expect(order().pricing).toMatchObject({
      lineDiscountAmount: 10,
      subtotal: 90,
      discountAmount: 18,
    });
  });

  it('without line discounts the bill discount alone is judged, as before', async () => {
    const { service, order } = setup();
    await service.applyDiscount(
      'r-1',
      'o-1',
      'u-1',
      { type: 'percentage', value: 20 } as never,
      STAFF,
    );
    expect(order().pricing.discountAmount).toBe(20);
  });

  it('a STAFF removal that would leave more than 20% off the bill needs a manager', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          discounted('i-1', 50, { type: 'fixed', value: 15 }),
          item('i-2', 50),
        ]),
      ],
    });
    // ₹15 of ₹100 (15%) → ₹15 of ₹50 (30%).
    await expect(
      service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', STAFF),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(order().items).toHaveLength(2);
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', MANAGER);
    expect(order().items).toHaveLength(1);
  });

  it('a quantity cut scales a fixed line discount with the line (5 × ₹50 with ₹50 off → 1 × ₹50 with ₹10 off)', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          {
            ...discounted('i-1', 250, { type: 'fixed', value: 50 }),
            quantity: 5,
            basePrice: 50,
          },
          item('i-2', 50),
        ]),
      ],
    });
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-1', quantity: 1 } as never,
      MANAGER,
    );
    const line = order().items.find((i: any) => i.id === 'i-1');
    expect(line).toMatchObject({ quantity: 1, totalPrice: 50 });
    // CH-FX2: the discount as given rides along (`basis`) for the next change.
    expect(line.lineDiscount).toEqual({
      type: 'fixed',
      value: 10,
      amount: 10,
      basis: { value: 50, quantity: 5 },
    });
    expect(order().pricing).toMatchObject({
      lineDiscountAmount: 10,
      subtotal: 90,
    });
  });

  it('CH-FX2: 3 → 1 → 3 gives back the same line and fixed discount, to the paisa', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          {
            ...discounted('i-1', 150, { type: 'fixed', value: 100 }),
            quantity: 3,
            basePrice: 50,
          },
          item('i-2', 50),
        ]),
      ],
    });
    const qty = (quantity: number) =>
      service.updateItemQuantity(
        'r-1',
        'o-1',
        'u-1',
        { itemId: 'i-1', quantity } as never,
        MANAGER,
      );
    await qty(1);
    let line = order().items.find((i: any) => i.id === 'i-1');
    expect(line).toMatchObject({ quantity: 1, totalPrice: 50 });
    expect(line.lineDiscount).toMatchObject({ value: 33.33, amount: 33.33 });
    await qty(3);
    line = order().items.find((i: any) => i.id === 'i-1');
    // Before CH-FX2: ₹99.99 off (33.33 × 3).
    expect(line).toMatchObject({ quantity: 3, totalPrice: 150 });
    expect(line.lineDiscount).toMatchObject({ value: 100, amount: 100 });
    expect(order().pricing).toMatchObject({
      lineDiscountAmount: 100,
      subtotal: 100,
    });
  });

  it('CH-FX2: the line total follows unit price × quantity (item + options), not the rounded previous total', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          { ...item('i-1', 0.3), quantity: 3, basePrice: 0.1 },
          item('i-2', 50),
        ]),
      ],
    });
    for (const quantity of [7, 1, 3, 10]) {
      await service.updateItemQuantity(
        'r-1',
        'o-1',
        'u-1',
        { itemId: 'i-1', quantity } as never,
        MANAGER,
      );
      const line = order().items.find((i: any) => i.id === 'i-1');
      expect(line.totalPrice).toBe(Math.round(quantity * 10) / 100);
    }
  });

  it('CH-FX2: a line total that does not divide by its quantity scales from the unit price rounded to the paisa (deliberate)', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          { ...item('i-1', 100), quantity: 3, basePrice: 33.33 },
          item('i-2', 50),
        ]),
      ],
    });
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-1', quantity: 6 } as never,
      MANAGER,
    );
    // ₹33.33 a unit × 6 (was ₹100 / 3 × 6 = ₹200).
    expect(order().items[0]).toMatchObject({ quantity: 6, totalPrice: 199.98 });
  });

  it('CH-FX2: a STAFF quantity cut that would leave more than 20% off the bill needs a manager', async () => {
    const { service, order } = setup({
      orders: [
        lineOrder([
          discounted('i-1', 50, { type: 'fixed', value: 15 }),
          { ...item('i-2', 150), quantity: 3, basePrice: 50 },
        ]),
      ],
    });
    // ₹15 of ₹200 (7.5%) → ₹15 of ₹100 (15%): within the cap.
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-2', quantity: 1 } as never,
      STAFF,
    );
    expect(order().items[1]).toMatchObject({ quantity: 1, totalPrice: 50 });
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-2', quantity: 3 } as never,
      MANAGER,
    );
    // Now with a ₹30 line discount: ₹30 of ₹200 (15%) → ₹30 of ₹100 (30%).
    order().items[0].lineDiscount = { type: 'fixed', value: 30, amount: 30 };
    await expect(
      service.updateItemQuantity(
        'r-1',
        'o-1',
        'u-1',
        { itemId: 'i-2', quantity: 1 } as never,
        STAFF,
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(order().items[1]).toMatchObject({ quantity: 3, totalPrice: 150 });
    // A manager may.
    await service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-1',
      { itemId: 'i-2', quantity: 1 } as never,
      MANAGER,
    );
    expect(order().items[1]).toMatchObject({ quantity: 1 });
  });
});

describe('RX-20: a sale’s commission follows its lines', () => {
  it('a removed line stops earning; the rest is recomputed on the net taxable value', async () => {
    const { db, service } = setup({
      orders: [
        lineOrder(
          [
            discounted('i-1', 50, { type: 'fixed', value: 10 }),
            item('i-2', 50),
          ],
          { salesStaffId: 'u-priya' },
        ),
      ],
    });
    const rows = withCommission(db);
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', MANAGER);
    expect(db.client.staffCommission.deleteMany).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        orderId: 'o-1',
        orderLineId: { not: null },
        salesReturnId: null,
      },
    });
    // 10% of i-1's net taxable value (₹40).
    expect(rows).toEqual([
      expect.objectContaining({
        businessUserId: 'bu-priya',
        orderLineId: 'i-1',
        basisAmount: 40,
        amount: 4,
        currency: 'INR',
      }),
    ]);
  });

  it('a cancelled sale earns nothing', async () => {
    const { db, service } = setup({
      orders: [
        lineOrder([item('i-1', 50), item('i-2', 50)], {
          salesStaffId: 'u-priya',
        }),
      ],
    });
    const rows = withCommission(db);
    rows.push({ orderLineId: 'i-1' });
    await service.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled' } as never,
      MANAGER,
    );
    expect(db.client.staffCommission.deleteMany).toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it('an order with no salesperson touches no commission row', async () => {
    const { db, service } = setup({
      orders: [lineOrder([item('i-1', 50), item('i-2', 50)])],
    });
    withCommission(db);
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', MANAGER);
    expect(db.client.staffCommission.count).not.toHaveBeenCalled();
    expect(db.client.staffCommission.deleteMany).not.toHaveBeenCalled();
  });

  it('an order a return already reversed is left alone', async () => {
    const { db, service } = setup({
      orders: [
        lineOrder([item('i-1', 50), item('i-2', 50)], {
          salesStaffId: 'u-priya',
        }),
      ],
    });
    withCommission(db);
    db.client.staffCommission.count.mockResolvedValue(1);
    await service.removeItemFromOrder('r-1', 'o-1', 'u-1', 'i-2', MANAGER);
    expect(db.client.staffCommission.deleteMany).not.toHaveBeenCalled();
  });
});

describe('RX-20: re-prices take the coupon off the net subtotal', () => {
  it('a 10% coupon on a bill with line discounts stays 10% of the net after a re-price', () => {
    const { service } = setup();
    const reprice = (
      service as unknown as {
        repriceFrom: (p: unknown, items: unknown[]) => any;
      }
    ).repriceFrom.bind(service);
    const items = [
      discounted('i-1', 2000, { type: 'fixed', value: 500 }),
      item('i-2', 100),
    ] as OrderItem[];
    const priced = reprice(
      {
        subtotal: 1500,
        taxRate: 0,
        taxAmount: 0,
        discountAmount: 150,
        serviceCharge: 0,
        total: 1350,
        taxContext: { mode: 'flat' },
        coupon: {
          couponId: 'cp-1',
          code: 'TEN',
          type: 'percent',
          value: 10,
          maxDiscount: null,
          minOrderValue: 1550,
        },
      },
      items,
    );
    // Net ₹1,600 (₹2,100 less ₹500): the coupon is ₹160, not 10% of the gross ₹2,100.
    expect(priced).toMatchObject({
      subtotal: 1600,
      lineDiscountAmount: 500,
      discountAmount: 160,
    });
    expect(items[0].lineDiscount?.amount).toBe(500);
    // Its minimum is judged on the net too: ₹1,650 is above ₹1,600, so it drops off.
    const below = reprice(
      {
        subtotal: 1600,
        taxRate: 0,
        taxAmount: 0,
        discountAmount: 160,
        serviceCharge: 0,
        total: 1440,
        taxContext: { mode: 'flat' },
        coupon: {
          couponId: 'cp-1',
          code: 'TEN',
          type: 'percent',
          value: 10,
          maxDiscount: null,
          minOrderValue: 1650,
        },
      },
      items,
    );
    expect(below.coupon).toBeUndefined();
    expect(below.discountAmount).toBe(0);
  });
});
