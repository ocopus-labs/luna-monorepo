/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// CAT-9: order lines reference the variant. OrderService.createOrder,
// quoteOrder and addItemsToOrder run for real on the in-memory orders table
// (the order-tax-inclusive.spec.ts harness): the variant's price is charged,
// the line stores `variantId` + `variant`, a stale variant price is a 400,
// the MRP cap is the variant's own (else the item's), the TAX-1 slab follows
// the variant's price.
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
import type { OrderItem } from './interfaces';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-jacket',
      name: 'Wool jacket',
      price: 2400,
      mrp: 2999,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '6201',
      customTaxRate: 5,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'v-m', values: { size: 'M' }, sku: 'JKT-M' },
        { id: 'v-xxl', values: { size: 'XXL' }, price: 2800, mrp: 2799 },
        { id: 'v-3xl', values: { size: '3XL' }, price: 3100 },
      ],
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

const line = (
  variantId: string | null,
  quantity: number,
  basePrice: number,
) => ({
  menuItemId: 'm-jacket',
  name: 'Wool jacket',
  quantity,
  basePrice,
  ...(variantId && { variantId }),
});

const create = (s: OrderService, dto: Record<string, unknown>) =>
  s.createOrder(
    'r-1',
    'u-1',
    'Owner',
    { orderType: 'takeaway', ...dto } as never,
    { actorRole: 'business_owner' },
  );

const reason = async (p: Promise<unknown>) => {
  const err = await p.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(BadRequestException);
  return ((err as BadRequestException).getResponse() as any).details;
};

describe('CAT-9: variant lines on a till order', () => {
  it('charges each variant its own price, stores the variant, rates the slab per variant', async () => {
    const { service } = setup({});
    const { order } = await create(service, {
      items: [line('v-m', 1, 2400), line('v-3xl', 1, 3100)],
    });
    const items = order.items as unknown as OrderItem[];
    expect(items.map((i) => [i.name, i.basePrice, i.variantId])).toEqual([
      ['Wool jacket · M', 2400, 'v-m'],
      ['Wool jacket · 3XL', 3100, 'v-3xl'],
    ]);
    expect(items[0].variant).toEqual({ id: 'v-m', label: 'M', sku: 'JKT-M' });
    const tax = (order.pricing as Record<string, any>).taxBreakdown.items;
    expect(tax.map((t: any) => t.taxRate)).toEqual([5, 18]);
  });

  it('refuses a variant-less line, an unknown variant and a stale variant price', async () => {
    const { service } = setup({});
    expect(
      await reason(create(service, { items: [line(null, 1, 2400)] })),
    ).toMatchObject({
      reason: 'variant_required',
    });
    expect(
      await reason(create(service, { items: [line('v-nope', 1, 2400)] })),
    ).toMatchObject({
      reason: 'variant_unknown',
    });
    expect(
      await reason(create(service, { items: [line('v-3xl', 1, 2400)] })),
    ).toMatchObject({
      reason: 'item_price_changed',
      variantId: 'v-3xl',
    });
  });

  it("caps a tag-priced line at the variant's own MRP, else the item's", async () => {
    const { service } = setup(INCLUSIVE);
    // XXL: 2,800 against its own MRP 2,799.
    expect(
      await reason(create(service, { items: [line('v-xxl', 1, 2800)] })),
    ).toMatchObject({
      reason: 'price_above_mrp',
      mrp: 2799,
      unitPrice: 2800,
    });
    // 3XL has none: the item's 2,999 caps its 3,100.
    expect(
      await reason(create(service, { items: [line('v-3xl', 1, 3100)] })),
    ).toMatchObject({
      reason: 'price_above_mrp',
      mrp: 2999,
    });
    // M inherits 2,400 under the item's 2,999: sold.
    const { order } = await create(service, { items: [line('v-m', 1, 2400)] });
    expect((order.pricing as Record<string, any>).total).toBe(2400);
  });

  it('a quote prices and echoes the variant', async () => {
    const { service } = setup({});
    const q = await service.quoteOrder('r-1', {
      orderType: 'takeaway',
      items: [line('v-3xl', 2, 3100)],
    } as never);
    expect(q.lines[0]).toMatchObject({
      variantId: 'v-3xl',
      name: 'Wool jacket · 3XL',
      basePrice: 3100,
      totalPrice: 6200,
    });
    expect(
      await reason(
        service.quoteOrder('r-1', {
          orderType: 'takeaway',
          items: [line(null, 1, 2400)],
        } as never),
      ),
    ).toMatchObject({ reason: 'variant_required' });
  });

  it('added items keep their variant and price', async () => {
    const { service, store } = setup({});
    const { order } = await create(service, { items: [line('v-m', 1, 2400)] });
    await service
      .addItemsToOrder('r-1', order.id, 'u-1', {
        items: [line('v-3xl', 1, 3100)],
      } as never)
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.message.includes('emitOrderUpdated')))
          throw e;
      });
    const row = store.orders.find((o: any) => o.id === order.id);
    const added = (row.items as OrderItem[])[1];
    expect(added).toMatchObject({
      variantId: 'v-3xl',
      variant: { id: 'v-3xl', label: '3XL' },
      basePrice: 3100,
      totalPrice: 3100,
    });
  });
});
