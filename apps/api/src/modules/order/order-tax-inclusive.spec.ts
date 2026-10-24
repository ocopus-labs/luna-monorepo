/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// TAX-2: tax-inclusive (MRP) prices on the server. OrderService.createOrder,
// quoteOrder, the re-price and the offline pricing kit run for real on the
// in-memory orders table (the order-tax-rules.spec.ts harness).
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 7, businessDay: '2026-10-24' }),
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

import { BadRequestException } from '@nestjs/common';
import { OrderService } from './order.service';
import type { OrderItem, OrderPricing } from './interfaces';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-blazer',
      name: 'Linen blazer',
      price: 3000,
      mrp: 3299,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '620333',
      customTaxRate: 5,
    },
    {
      id: 'm-tee',
      name: 'Cotton tee',
      price: 999,
      mrp: 999,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '61091000',
      customTaxRate: 5,
    },
    {
      id: 'm-alter',
      name: 'Alteration',
      price: 200,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '998821',
      customTaxRate: 18,
    },
    {
      id: 'm-over',
      name: 'Jeans',
      price: 2000,
      mrp: 1999,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '6203',
      customTaxRate: 5,
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: false }],
  modifierGroups: [],
};

const INCLUSIVE = {
  pricesIncludeTax: true,
  itemPriceInclusion: { 'm-alter': false },
};

/** A GST retail shop in Karnataka pricing at the tag (GST inside), alterations ex-tax. */
function setup(tax: Record<string, unknown> = INCLUSIVE) {
  // Read live, so a test can flip the setting between calls.
  const settings = {
    get tax() {
      return {
        enabled: true,
        regime: 'gst_india',
        regionCode: '29',
        defaultTaxRate: 5,
        ...tax,
      };
    },
  };
  const { store } = createFakeOrderStore({
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        type: 'retail',
        settings,
        enabledFeatures: [],
        timezone: 'Asia/Kolkata',
      }),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
    // The order row lock of add-items.
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'locked' }]),
    payment: { findMany: jest.fn().mockResolvedValue([]) },
  });
  // Add-items reads the order it locked from the in-memory table.
  (store.client.order as { findFirst: jest.Mock }).findFirst = jest.fn(
    ({ where }: { where: { id: string } }) =>
      Promise.resolve(store.orders.find((o: any) => o.id === where.id) ?? null),
  );
  // The re-priced write of add-items lands on the in-memory row.
  (store.client.order as { updateMany: jest.Mock }).updateMany = jest.fn(
    ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const row = store.orders.find((o: any) => o.id === where.id);
      if (row) Object.assign(row, data);
      return Promise.resolve({ count: row ? 1 : 0 });
    },
  );
  const taxService = {
    getSettings: jest.fn(() => Promise.resolve(settings.tax)),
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
    { emit: jest.fn() } as never,
    {} as never,
  );
  return { service, store };
}

const line = (menuItemId: string, quantity: number) => {
  const m = MENU.items.find((i) => i.id === menuItemId)!;
  return { menuItemId, name: m.name, quantity, basePrice: m.price };
};

const create = (s: OrderService, dto: Record<string, unknown>) =>
  s.createOrder(
    'r-1',
    'u-1',
    'Owner',
    { orderType: 'takeaway', ...dto } as never,
    { actorRole: 'business_owner' },
  );

type Repricer = (existing: OrderPricing, items: OrderItem[]) => OrderPricing;
const repriceFrom = (s: OrderService): Repricer => {
  const internal = s as unknown as { repriceFrom: Repricer };
  return internal.repriceFrom.bind(s) as Repricer;
};

describe('TAX-2: tax-inclusive prices on a till order', () => {
  it('the customer pays the tag; context and lines are stamped; tax is back-calculated', async () => {
    const { service } = setup();
    const { order } = await create(service, { items: [line('m-tee', 2)] });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      subtotal: 1998,
      total: 1998,
      taxInclusive: true,
      taxIncluded: 95.14,
    });
    expect(pricing.taxContext.pricesIncludeTax).toBe(true);
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxableValue: 1902.86,
      taxRate: 5,
      taxInclusive: true,
    });
    expect((order.items as unknown as OrderItem[])[0].taxInclusive).toBe(true);
  });

  it('a 15% discount takes a 3,000 (incl.) blazer under the slab: 2,550 at 5%', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [line('m-blazer', 1)],
      discount: { type: 'percentage', value: 15, reason: 'Festive' },
    });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      discountAmount: 450,
      total: 2550,
      taxAmount: 121.42,
    });
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxableValue: 2428.58,
      taxRate: 5,
      taxRule: 'in-apparel-62-lte',
    });
  });

  it('a per-item exception adds its GST on top', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [line('m-tee', 1), line('m-alter', 1)],
    });
    expect((order.pricing as Record<string, any>).total).toBe(1235); // 999 + 200 + 18% of 200
    expect(
      (order.items as unknown as OrderItem[]).map((i) => i.taxInclusive),
    ).toEqual([true, false]);
  });

  it('the quote prices the same way', async () => {
    const { service } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'takeaway',
      items: [line('m-blazer', 1)],
    } as never);
    expect(quote.pricing.total).toBe(3000);
    expect((quote.pricing as Record<string, any>).taxIncluded).toBe(457.62);
  });

  it('a re-price keeps the stamped context, even for a line without the flag', async () => {
    const { service } = setup();
    const { order } = await create(service, { items: [line('m-tee', 1)] });
    const stored = order.pricing as unknown as OrderPricing;
    const items = order.items as unknown as OrderItem[];
    expect(repriceFrom(service)(stored, items).total).toBe(999);
    const bare = items.map((i) => {
      const copy = { ...i };
      delete copy.taxInclusive;
      return copy;
    });
    expect(repriceFrom(service)(stored, bare).total).toBe(999);
  });

  it('a tax-exclusive business adds GST on top and stamps nothing new', async () => {
    const { service } = setup({});
    const { order } = await create(service, { items: [line('m-tee', 1)] });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing.total).toBe(1048.96);
    expect(pricing.taxInclusive).toBeUndefined();
    expect(pricing.taxContext.pricesIncludeTax).toBeUndefined();
    expect('taxInclusive' in (order.items as unknown as OrderItem[])[0]).toBe(
      false,
    );
  });

  it('refuses a line priced above its MRP (400 ORDER_ITEM_INVALID price_above_mrp)', async () => {
    const { service } = setup();
    const err = await create(service, { items: [line('m-over', 1)] }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'ORDER_ITEM_INVALID',
      details: {
        reason: 'price_above_mrp',
        mrp: 1999,
        unitPrice: 2000,
        lineIndex: 0,
      },
    });
  });

  it('the offline pricing kit carries the setting and the exceptions', async () => {
    const { service } = setup();
    const kit = await service.offlinePricingKit('r-1');
    expect(kit.tax).toMatchObject({ mode: 'regime', pricesIncludeTax: true });
    expect(kit.priceInclusion).toEqual({ 'm-alter': false });
  });
});

describe('TAX-2: open orders keep their own setting', () => {
  it('lines added after the setting is turned on follow the order (exclusive), not today', async () => {
    const tax: Record<string, unknown> = {};
    const { service, store } = setup(tax);
    const { order } = await create(service, { items: [line('m-tee', 1)] });
    expect((order.pricing as Record<string, any>).total).toBe(1048.96);
    tax.pricesIncludeTax = true; // the owner flips the setting
    // The socket emit after commit has no gateway here; the write is done.
    await service
      .addItemsToOrder('r-1', order.id, 'u-1', {
        items: [line('m-tee', 1)],
      } as never)
      .catch((e: unknown) => {
        if (!String(e).includes('emitOrderUpdated')) throw e;
      });
    const pricing = store.orders.find((o: any) => o.id === order.id).pricing;
    expect(pricing.total).toBe(2097.92); // both tees ex-tax: 2 × 1,048.96
    expect(pricing.taxInclusive).toBeUndefined();
  });

  it('lines added after the setting is turned off still cost the tag', async () => {
    const tax: Record<string, unknown> = { pricesIncludeTax: true };
    const { service, store } = setup(tax);
    const { order } = await create(service, { items: [line('m-tee', 1)] });
    tax.pricesIncludeTax = false;
    // The socket emit after commit has no gateway here; the write is done.
    await service
      .addItemsToOrder('r-1', order.id, 'u-1', {
        items: [line('m-tee', 1)],
      } as never)
      .catch((e: unknown) => {
        if (!String(e).includes('emitOrderUpdated')) throw e;
      });
    const pricing = store.orders.find((o: any) => o.id === order.id).pricing;
    expect(pricing.total).toBe(1998);
  });

  it('a tax-exclusive business never refuses a price above MRP (the cap is for tag prices)', async () => {
    const { service } = setup({});
    const { order } = await create(service, { items: [line('m-over', 1)] });
    expect((order.pricing as Record<string, any>).total).toBe(2100);
  });
});
