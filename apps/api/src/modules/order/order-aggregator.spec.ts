/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// AG-02: Swiggy & Zomato orders keyed in at the till. OrderService.createOrder
// and quoteOrder run for real on the in-memory orders table (the same
// harness as order-idempotency.spec.ts), so the tax treatment, the payment
// to the app, the missing dispatch row and the duplicate guard are proven
// from the rows the transaction writes, and rolled back with it.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 7, businessDay: '2026-10-12' }),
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
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrderService } from './order.service';
import { assertAppOrderEditable } from './order-aggregator';
import { buildOrderReceipt } from './order-receipt';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-1',
      name: 'Paneer Tikka',
      price: 250,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '996331',
    },
    {
      id: 'm-2',
      name: 'Butter Naan',
      price: 50,
      isAvailable: true,
      categoryId: 'c-1',
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: true }],
  modifierGroups: [],
};

/** A GST business (5% default) with a 10% service charge on its own orders. */
function setup(settings: Record<string, unknown> = {}) {
  const { store, insertOrder } = createFakeOrderStore({
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        type: 'restaurant',
        // Tax settings ride on the outlet row createOrder reads once (perf
        // PR 2); taxService.getSettings below serves the other readers.
        settings: {
          serviceCharge: 10,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '29',
            defaultTaxRate: 5,
          },
          ...settings,
        },
        enabledFeatures: [],
        timezone: 'Asia/Kolkata',
      }),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
    payment: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        store.sideEffects.push({ table: 'payment', data });
        return Promise.resolve({ id: `pay-${store.sideEffects.length}` });
      }),
    },
  });
  // The duplicate pre-check and the lost-race lookup read by channel + id.
  store.client.order.findFirst = jest.fn(
    ({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        store.orders.find(
          (o) =>
            o.businessId === where.businessId &&
            where.channel !== undefined &&
            o.channel === where.channel &&
            o.externalOrderId === where.externalOrderId,
        ) ?? null,
      ),
  );
  const events = { emit: jest.fn() };
  const taxService = {
    getSettings: jest.fn().mockResolvedValue({
      enabled: true,
      regime: 'gst_india',
      regionCode: '29',
      defaultTaxRate: 5,
    }),
  };
  const service = orderServiceWithPacks(
    store.client,
    {} as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {} as never,
    {} as never,
    taxService as never,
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
      getMenu: jest.fn().mockResolvedValue(MENU),
    } as never,
    events as never,
    {} as never,
  );
  return { service, store, insertOrder, events };
}

const lines = [
  { menuItemId: 'm-1', name: 'Paneer Tikka', quantity: 2, basePrice: 250 },
  { menuItemId: 'm-2', name: 'Butter Naan', quantity: 2, basePrice: 50 },
];

const appCart = (over: Record<string, unknown> = {}) =>
  ({
    orderType: 'delivery',
    orderSource: 'aggregator',
    channel: 'swiggy',
    externalOrderId: '#4521',
    items: lines,
    ...over,
  }) as never;

const create = (s: OrderService, dto: never) =>
  s.createOrder('r-1', 'u-1', 'Cashier', dto, { actorRole: 'staff' });

const codeOf = (e: unknown) =>
  (e as { getResponse(): { code?: string } }).getResponse().code;

describe('app order: tax is decided by the server (s.9(5))', () => {
  it('a Swiggy order carries no output GST, no service charge, and is stamped ecom_9_5', async () => {
    const { service, store } = setup();
    const { order } = await create(service, appCart());

    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      subtotal: 600,
      serviceCharge: 0,
      taxAmount: 0,
      taxRate: 0,
      total: 600,
    });
    expect(pricing.taxBreakdown).toBeUndefined();
    expect(pricing.taxContext).toMatchObject({ orderTaxRegime: 'ecom_9_5' });
    // Each line rated 0, its SAC/HSN kept for reporting.
    const items = order.items as Array<Record<string, unknown>>;
    expect(items.map((i) => i.taxRate)).toEqual([0, 0]);
    expect(items[0].taxCode).toBe('996331');

    expect(store.orders[0]).toMatchObject({
      orderSource: 'aggregator',
      channel: 'swiggy',
      externalOrderId: '4521',
      taxRegime: 'ecom_9_5',
      orderType: 'delivery',
    });
  });

  it('the same cart from the till is taxed as usual (the source, not the body, decides)', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      orderType: 'dine_in',
      items: lines,
    } as never);
    const pricing = order.pricing as Record<string, any>;
    // A dine-in till order: 600 + 10% service charge = 660 taxable, 5% GST
    // = 33 (a takeaway would take no service charge, QA P0-4).
    expect(pricing).toMatchObject({
      serviceCharge: 60,
      taxAmount: 33,
      total: 693,
    });
    expect(order).not.toHaveProperty('taxRegime', 'ecom_9_5');
  });

  it('the quote prices an app cart the same way and says why', async () => {
    const { service } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'delivery',
      orderSource: 'aggregator',
      channel: 'zomato',
      items: lines,
    } as never);
    expect(quote.pricing).toMatchObject({
      taxAmount: 0,
      serviceCharge: 0,
      total: 600,
    });
    expect(quote.taxRegime).toBe('ecom_9_5');
    expect(quote.taxNote).toBe('Tax paid by Zomato (9(5))');
  });

  it('a till quote is regular with no note', async () => {
    const { service } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'takeaway',
      items: lines,
    } as never);
    expect(quote.taxRegime).toBe('regular');
    expect(quote.taxNote).toBeNull();
    expect(quote.pricing.taxAmount).toBeGreaterThan(0);
  });
});

describe('app order: what the quote shows is what is paid to the app', () => {
  it('the quote total equals the created aggregator payment', async () => {
    const { service, store } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'delivery',
      orderSource: 'aggregator',
      channel: 'swiggy',
      items: lines,
    } as never);
    await create(service, appCart());
    const payment = store.sideEffects.find((e) => e.table === 'payment');
    expect(payment?.data.amount).toBe(quote.pricing.total);
  });

  it('a manual discount (a restaurant-funded app offer) is allowed and still carries no GST', async () => {
    // Decision (review S2): the app's bill can show an offer the restaurant
    // funds; the cashier matches it with a discount. It is priced and capped
    // by the server like any till discount, and the app is paid the rest.
    const { service, store } = setup();
    const { order } = await service.createOrder(
      'r-1',
      'u-1',
      'Manager',
      appCart({ discount: { type: 'percentage', value: 10 } }),
      { actorRole: 'manager' },
    );
    expect(order.pricing).toMatchObject({
      subtotal: 600,
      discountAmount: 60,
      taxAmount: 0,
      total: 540,
    });
    const payment = store.sideEffects.find((e) => e.table === 'payment');
    expect(payment?.data).toMatchObject({ method: 'aggregator', amount: 540 });
  });
});

describe('app order: paid to the app inside the create transaction', () => {
  it('writes one completed `aggregator` payment for the whole total, and the order is settled', async () => {
    const { service, store } = setup();
    const { order } = await create(service, appCart());

    const payments = store.sideEffects.filter((e) => e.table === 'payment');
    expect(payments).toHaveLength(1);
    expect(payments[0].data).toMatchObject({
      businessId: 'r-1',
      orderId: order.id,
      method: 'aggregator',
      status: 'completed',
      amount: 600,
      currency: 'INR',
      idempotencyKey: `aggregator:${order.id}`,
      taxDetails: { taxAmount: 0, taxRegime: 'ecom_9_5' },
    });
    expect(store.orders[0]).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    // Its supply is dated now (D10), but it takes no tax-invoice number.
    expect(store.orders[0].invoicedAt).toBeInstanceOf(Date);
    expect(store.orders[0].invoiceNumber).toBeUndefined();
  });

  it('never creates a dispatch (delivery) row: the app delivers its own orders', async () => {
    const { service, store } = setup();
    await create(service, appCart());
    expect(store.sideEffects.some((e) => e.table === 'delivery')).toBe(false);
  });

  it('a till delivery order still gets its dispatch row and no payment', async () => {
    const { service, store } = setup();
    await create(service, { orderType: 'delivery', items: lines } as never);
    expect(store.sideEffects.some((e) => e.table === 'delivery')).toBe(true);
    expect(store.sideEffects.some((e) => e.table === 'payment')).toBe(false);
    expect(store.orders[0]).toMatchObject({ paymentStatus: 'pending' });
  });

  it('a rolled-back create leaves no payment behind', async () => {
    const { service, store } = setup();
    store.client.outboxEvent.create = jest
      .fn()
      .mockRejectedValue(new Error('outbox down'));
    await expect(create(service, appCart())).rejects.toThrow('outbox down');
    expect(store.orders).toHaveLength(0);
    expect(store.sideEffects).toHaveLength(0);
  });

  it('the audit trail names the app and its order id', async () => {
    const { service } = setup();
    const { order } = await create(service, appCart());
    const created = (order.auditTrail as Array<Record<string, any>>)[0];
    expect(created.details).toMatchObject({
      orderSource: 'aggregator',
      channel: 'swiggy',
      externalOrderId: '4521',
      taxRegime: 'ecom_9_5',
    });
  });
});

describe('app order id: one order per business and app', () => {
  it('a second order with the same app id is a 409 AGGREGATOR_ORDER_DUPLICATE, nothing written', async () => {
    const { service, store } = setup();
    const first = await create(service, appCart());
    const effects = store.sideEffects.length;

    const err = await create(
      service,
      appCart({ externalOrderId: ' 4521 ' }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'AGGREGATOR_ORDER_DUPLICATE',
      details: {
        channel: 'swiggy',
        externalOrderId: '4521',
        orderId: first.order.id,
      },
    });
    expect(store.orders).toHaveLength(1);
    expect(store.sideEffects).toHaveLength(effects);
  });

  it('the same id on another app is a different order', async () => {
    const { service, store } = setup();
    await create(service, appCart());
    await create(service, appCart({ channel: 'zomato' }));
    expect(store.orders.map((o) => o.channel)).toEqual(['swiggy', 'zomato']);
  });

  it('two tills racing on one app id: the loser gets the 409 and rolls back', async () => {
    const { service, store, insertOrder } = setup();
    store.beforeNextCreate(() => {
      insertOrder({
        id: 'o-winner',
        orderNumber: 'ORD-WIN',
        businessId: 'r-1',
        channel: 'swiggy',
        externalOrderId: '4521',
      });
      throw Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
      });
    });
    const err = await create(service, appCart()).catch((e: unknown) => e);
    expect(codeOf(err)).toBe('AGGREGATOR_ORDER_DUPLICATE');
    expect(store.orders.map((o) => o.id)).toEqual(['o-winner']);
    expect(store.sideEffects).toHaveLength(0);
  });
});

describe('app order: what the body may not ask for', () => {
  it.each([
    ['no app id', { externalOrderId: undefined }, 'external_order_id_invalid'],
    [
      'a junk app id',
      { externalOrderId: '12;DROP' },
      'external_order_id_invalid',
    ],
    ['no channel', { channel: undefined }, 'channel_required'],
    ['a table', { tableId: 't-1' }, 'table'],
    ['dine-in', { orderType: 'dine_in' }, 'order_type'],
    ['a customer', { customerId: 'cust-1' }, 'customer'],
    ['a coupon', { couponCode: 'SAVE10' }, 'coupon'],
    ['points', { loyaltyRedemption: { points: 10 } }, 'points'],
  ])('%s → 400 AGGREGATOR_ORDER_INVALID', async (_label, over, reason) => {
    const { service, store } = setup();
    const err = await create(service, appCart(over)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'AGGREGATOR_ORDER_INVALID',
      details: { reason },
    });
    expect(store.orders).toHaveLength(0);
  });

  it('an app or app id on a till order is refused', async () => {
    const { service } = setup();
    const err = await create(service, {
      orderType: 'takeaway',
      channel: 'swiggy',
      items: lines,
    } as never).catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'AGGREGATOR_ORDER_INVALID',
      details: { reason: 'not_an_app_order' },
    });
  });

  it('an app switched off in Settings › Online apps is refused (Other is off by default)', async () => {
    const { service } = setup();
    const err = await create(service, appCart({ channel: 'other' })).catch(
      (e: unknown) => e,
    );
    expect(codeOf(err)).toBe('AGGREGATOR_CHANNEL_DISABLED');

    const off = setup({
      aggregators: { channels: [{ channel: 'swiggy', enabled: false }] },
    });
    expect(codeOf(await create(off.service, appCart()).catch((e) => e))).toBe(
      'AGGREGATOR_CHANNEL_DISABLED',
    );
  });
});

describe('app orders are fixed once placed', () => {
  it('lines, discount, table and promotions are locked (409 AGGREGATOR_ORDER_LOCKED)', () => {
    let err: unknown;
    try {
      assertAppOrderEditable({ orderSource: 'aggregator' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConflictException);
    expect(codeOf(err)).toBe('AGGREGATOR_ORDER_LOCKED');
    expect(() => assertAppOrderEditable({ orderSource: 'pos' })).not.toThrow();
    expect(() => assertAppOrderEditable({})).not.toThrow();
  });
});

describe('the bill of an app order (AG-03)', () => {
  it('prints the app and its id, no GST lines, and the 9(5) line; no invoice number', async () => {
    const { service, store } = setup();
    await create(service, appCart());
    const row = store.orders[0];
    const receipt = buildOrderReceipt(
      { ...row, invoiceNumber: null, status: 'active' } as never,
      [
        {
          id: 'pay-1',
          paymentNumber: 'PAY-1',
          method: 'aggregator',
          status: 'completed',
          amount: 600,
          refunds: [],
          createdAt: new Date(),
        } as never,
      ],
      { name: 'Spice Route' },
    );
    expect(receipt.order).toMatchObject({
      channel: 'swiggy',
      externalOrderId: '4521',
      taxRegime: 'ecom_9_5',
      invoiceNumber: null,
    });
    expect(receipt.pricing.taxLines).toEqual([]);
    expect(receipt.pricing.taxAmount).toBe(0);
    expect(receipt.pricing.taxNote).toBe(
      'GST payable by Swiggy (e-commerce operator) under section 9(5)',
    );
    expect(receipt.totals).toMatchObject({ paid: 600, balanceDue: 0 });
  });

  it('a till bill has no tax note', () => {
    const receipt = buildOrderReceipt(
      {
        id: 'o-1',
        orderNumber: 'ORD-1',
        invoiceNumber: 'INV/2026-27/0001',
        orderType: 'takeaway',
        status: 'completed',
        paymentStatus: 'paid',
        tableNumber: null,
        staffName: null,
        currency: 'INR',
        createdAt: new Date(),
        items: [],
        pricing: { subtotal: 0, total: 0, taxAmount: 0 },
      },
      [],
      { name: 'Spice Route' },
    );
    expect(receipt.pricing.taxNote).toBeNull();
    expect(receipt.order).toMatchObject({
      channel: null,
      taxRegime: 'regular',
    });
  });
});
