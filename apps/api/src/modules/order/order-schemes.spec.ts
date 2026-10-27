/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/require-await -- jest mocks and fake-db rows are untyped */
// RX-21: schemes on the server (createOrder, quoteOrder, re-prices).
// OrderService.createOrder and quoteOrder run for real on the in-memory
// orders table (the order-tax-rules.spec.ts harness): what the transaction
// writes (lines, pricing, salesperson, commission rows) is what is checked.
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

import { OrderService } from './order.service';
import type { OrderItem } from './interfaces';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const MENU = {
  items: [
    {
      id: 'm-blazer',
      name: 'Linen blazer',
      price: 2800,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '620333',
      customTaxRate: 5,
    },
    {
      id: 'm-tee',
      name: 'Cotton tee',
      price: 999,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '61091000',
      customTaxRate: 5,
    },
    {
      id: 'm-kurta',
      name: 'Kurta',
      price: 1500,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '6211',
      customTaxRate: 5,
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: false }],
  modifierGroups: [],
};

type PromoRow = Record<string, any>;
const row = (over: PromoRow): PromoRow => ({
  stackable: false,
  priority: 0,
  startsOn: null,
  endsOn: null,
  days: [],
  fromTime: null,
  toTime: null,
  rule: {},
  ...over,
});

/** A GST retail business in Karnataka with Promotions on (unless `features`). */
function setup(promos: PromoRow[], features: string[] = ['promotions']) {
  const findMany = jest.fn(async ({ where }: any) => {
    // Own rows and the brand's (franchise membership, LOC-1); never all rows.
    expect(where.archivedAt).toBeNull();
    expect(where.active).toBe(true);
    expect(where.OR[0]).toEqual({ businessId: 'r-1' });
    // ... in the outlet's currency only (a ₹ scheme never reaches a £ till).
    expect(where.OR[1]).toEqual({
      franchise: {
        businesses: { some: { id: 'r-1' } },
        catalog: { is: { currency: 'INR' } },
      },
    });
    return promos;
  });
  const { store } = createFakeOrderStore({
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        type: 'retail',
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '29',
            defaultTaxRate: 5,
          },
        },
        enabledFeatures: features,
        timezone: 'Asia/Kolkata',
      }),
    },
    promotion: { findMany },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    commissionCategoryRate: { findMany: jest.fn().mockResolvedValue([]) },
    table: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
  });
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
    { emit: jest.fn() } as never,
    {} as never,
  );
  return { service, store, findMany };
}

const line = (menuItemId: string, quantity: number) => {
  const m = MENU.items.find((i) => i.id === menuItemId)!;
  return { menuItemId, name: m.name, quantity, basePrice: m.price };
};

const create = (
  s: OrderService,
  dto: Record<string, unknown>,
  actorRole = 'business_owner',
) =>
  s.createOrder(
    'r-1',
    'u-1',
    'Owner',
    { orderType: 'takeaway', ...dto } as never,
    { actorRole },
  );

const B1G1 = row({
  id: 'p-b1g1',
  name: 'Buy 1 get 1',
  kind: 'buy_x_get_y',
  rule: { buyQty: 1, getQty: 1, target: { menuItemIds: ['m-tee', 'm-kurta'] } },
});
const OUTER = row({
  id: 'p-outer',
  name: 'Outerwear 15%',
  kind: 'percent_off',
  rule: { value: 15, target: { categoryIds: ['c-1'] } },
});

describe('RX-21: schemes on a till order', () => {
  it('a buy-1-get-1 across two lines: the saving shared pro rata, tax on what is left', async () => {
    const { service } = setup([B1G1]);
    const { order } = await create(service, {
      items: [line('m-kurta', 1), line('m-tee', 1)],
    });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      promotionAmount: 999,
      subtotal: 1500,
      taxAmount: 75,
      total: 1575,
    });
    expect(pricing.promotions).toEqual([
      expect.objectContaining({
        id: 'p-b1g1',
        kind: 'buy_x_get_y',
        amount: 999,
      }),
    ]);
    expect(pricing.promotionRules.map((r: any) => r.id)).toEqual(['p-b1g1']);
    const items = order.items as unknown as OrderItem[];
    expect(items.map((i) => i.totalPrice)).toEqual([1500, 999]);
    expect(items.map((i) => i.promotionId)).toEqual(['p-b1g1', 'p-b1g1']);
    expect(items.map((i) => i.promotions![0].amount)).toEqual([599.64, 399.36]);
    expect(pricing.taxBreakdown.items.map((i: any) => i.taxableValue)).toEqual([
      900.36, 599.64,
    ]);
  });

  it('TAX-1: a 15% scheme takes a ₹2,800 blazer under the apparel slab (5%)', async () => {
    const { service } = setup([OUTER]);
    const { order } = await create(service, { items: [line('m-blazer', 1)] });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      promotionAmount: 420,
      subtotal: 2380,
      taxAmount: 119,
      total: 2499,
    });
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxableValue: 2380,
      taxRate: 5,
    });
  });

  it('a line discount comes off what the scheme left', async () => {
    const { service } = setup([OUTER]);
    const { order } = await create(service, {
      items: [
        { ...line('m-blazer', 1), discount: { type: 'percentage', value: 10 } },
      ],
    });
    const item = (order.items as unknown as OrderItem[])[0];
    expect(item.lineDiscount).toEqual({
      type: 'percentage',
      value: 10,
      amount: 238,
    });
    expect((order.pricing as any).subtotal).toBe(2142);
  });

  it('schemes are price rules: a STAFF 20% discount on top is within the cap', async () => {
    const { service } = setup([B1G1]);
    const { order } = await create(
      service,
      {
        items: [line('m-tee', 2)],
        discount: { type: 'percentage', value: 20 },
      },
      'staff',
    );
    expect(order.pricing as any).toMatchObject({
      promotionAmount: 999,
      subtotal: 999,
      discountAmount: 199.8,
    });
    await expect(
      create(
        service,
        {
          items: [line('m-tee', 2)],
          discount: { type: 'percentage', value: 25 },
        },
        'staff',
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
  });

  it('a scheme outside its window does not apply', async () => {
    const { service } = setup([
      { ...OUTER, startsOn: new Date('2099-01-01T00:00:00Z') },
    ]);
    const { order } = await create(service, { items: [line('m-blazer', 1)] });
    expect((order.pricing as any).promotionAmount).toBeUndefined();
    expect((order.pricing as any).promotionRules).toBeUndefined();
  });

  it('with Promotions off nothing is read (the plain sale keeps its statements)', async () => {
    const { service, findMany } = setup([OUTER], []);
    const { order } = await create(service, { items: [line('m-blazer', 1)] });
    expect(findMany).not.toHaveBeenCalled();
    expect(
      Object.keys(order.pricing as object).some((k) =>
        k.startsWith('promotion'),
      ),
    ).toBe(false);
  });

  it('the quote shows the scheme on each line', async () => {
    const { service } = setup([B1G1]);
    const quote = await service.quoteOrder(
      'r-1',
      { orderType: 'takeaway', items: [line('m-tee', 2)] } as never,
      { role: 'business_owner', userId: 'u-1' } as never,
    );
    expect(quote.pricing.promotionAmount).toBe(999);
    expect(quote.lines[0]).toMatchObject({
      promotionId: 'p-b1g1',
      promotionName: 'Buy 1 get 1',
      promotionAmount: 999,
    });
  });

  it('RX-22: the quote says what the cart is one step short of (a complete set: nothing)', async () => {
    const { service } = setup([B1G1]);
    const actor = { role: 'business_owner', userId: 'u-1' } as never;
    const one = await service.quoteOrder(
      'r-1',
      { orderType: 'takeaway', items: [line('m-tee', 1)] } as never,
      actor,
    );
    expect(one.promotionHints).toEqual([
      {
        promotionId: 'p-b1g1',
        name: 'Buy 1 get 1',
        kind: 'buy_x_get_y',
        addQty: 1,
        getQty: 1,
        getPercent: 100,
      },
    ]);
    const two = await service.quoteOrder(
      'r-1',
      { orderType: 'takeaway', items: [line('m-tee', 2)] } as never,
      actor,
    );
    expect(two.promotionHints).toBeUndefined();
  });

  it('RX-22: with Promotions off the quote has no hints and reads no schemes', async () => {
    const { service, findMany } = setup([B1G1], []);
    const quote = await service.quoteOrder(
      'r-1',
      { orderType: 'takeaway', items: [line('m-tee', 1)] } as never,
      { role: 'business_owner', userId: 'u-1' } as never,
    );
    expect(quote.promotionHints).toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('a re-price re-applies the rules: removing one of the pair loses the free unit', async () => {
    const { service } = setup([B1G1]);
    const { order } = await create(service, {
      items: [line('m-kurta', 1), line('m-tee', 1)],
    });
    const items = JSON.parse(JSON.stringify(order.items)) as OrderItem[];
    // The shared re-price every edit (void, removal, quantity, round) runs.
    const reprice = (pricing: unknown, lines: OrderItem[]) =>
      (service as any).repriceFrom(pricing, lines) as Record<string, any>;
    const kurtaOnly = [items[0]];
    const after = reprice(order.pricing, kurtaOnly);
    expect(after.promotionAmount).toBeUndefined();
    expect(after.promotionRules.map((r: any) => r.id)).toEqual(['p-b1g1']);
    expect(after.subtotal).toBe(1500);
    expect(kurtaOnly[0].promotions).toBeUndefined();
    // A tee added back in a later round completes the pair again.
    const again = reprice(after, [...kurtaOnly, { ...items[1], id: 'i-new' }]);
    expect(again.promotionAmount).toBe(999);
  });

  it('a line merged in from an order with a scheme loses its stale share when the target has none', async () => {
    const { service } = setup([B1G1]);
    const { order } = await create(service, {
      items: [line('m-kurta', 1), line('m-tee', 1)],
    });
    const moved = JSON.parse(JSON.stringify(order.items)) as OrderItem[];
    const reprice = (pricing: unknown, lines: OrderItem[]) =>
      (service as any).repriceFrom(pricing, lines) as Record<string, any>;
    // A target priced without any scheme.
    const plainPricing: Record<string, any> = {
      ...(order.pricing as Record<string, any>),
    };
    for (const k of [
      'promotionRules',
      'promotions',
      'promotionAmount',
      'promotionLines',
    ]) {
      delete plainPricing[k];
    }
    const after = reprice(plainPricing, moved);
    expect(after.promotionAmount).toBeUndefined();
    expect(after.subtotal).toBe(2499);
    expect(moved.every((i) => i.promotions === undefined)).toBe(true);
    // With the source's rules carried (as the merge does), the pair keeps its saving.
    const kept = reprice(
      {
        ...plainPricing,
        promotionRules: (order.pricing as any).promotionRules,
      },
      moved,
    );
    expect(kept.promotionAmount).toBe(999);
  });

  it('the STAFF cap on a void judges the remaining lines with their new scheme shares', () => {
    const rules = [
      {
        id: 'tier',
        name: '10% from 5,000',
        kind: 'bill_tier' as const,
        tiers: [{ minSubtotal: 5000, type: 'percentage' as const, value: 10 }],
      },
    ];
    const item = (id: string, total: number, extra: Partial<OrderItem> = {}) =>
      ({
        id,
        menuItemId: `m-${id}`,
        name: id,
        quantity: 1,
        basePrice: total,
        totalPrice: total,
        status: 'pending',
        ...extra,
      }) as OrderItem;
    // Before: 5,200 with the tier (520 off); a ₹900 line discount on the 4,900 line.
    const before = [
      item('a', 4900, {
        lineDiscount: { type: 'fixed', value: 900, amount: 900 },
        promotions: [{ id: 'tier', name: 't', amount: 490 }],
      }),
      item('b', 300, { promotions: [{ id: 'tier', name: 't', amount: 30 }] }),
    ];
    const pricing = { promotionRules: rules } as never;
    // Void b: 4,900 is under the tier, so the 900 is 18.4% of the bill: allowed.
    expect(() =>
      OrderService.assertLineDiscountShareKept(before, [before[0]], pricing, {
        role: 'staff',
      } as never),
    ).not.toThrow();
  });
});
