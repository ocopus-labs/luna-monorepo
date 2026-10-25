/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/require-await -- jest mocks and fake-db rows are untyped */
// RX-20: line discounts, salesperson and commission on the server.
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
      id: 'm-jacket',
      name: 'Wool jacket',
      price: 3200,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '6201',
      customTaxRate: 5,
    },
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
      id: 'm-bag',
      name: 'Canvas bag',
      price: 3000,
      isAvailable: true,
      categoryId: 'c-1',
      taxCode: '4202',
      customTaxRate: 18,
    },
  ],
  categories: [{ id: 'c-1', requiresKitchen: false }],
  modifierGroups: [],
};

let categoryRates: Array<{
  categoryId: string;
  rateType: string;
  rateValue: number;
}> = [];

/** A GST retail business in Karnataka (5% default, no service charge). */
function setup() {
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
        enabledFeatures: [],
        timezone: 'Asia/Kolkata',
      }),
    },
    // The team: Priya on 2%, Arun with no rate of his own.
    businessUser: {
      findMany: jest.fn(async ({ where }: any) => {
        expect(where.businessId).toBe('r-1');
        const team = [
          {
            id: 'bu-priya',
            userId: 'u-priya',
            commissionType: 'percentage',
            commissionValue: 2,
          },
          {
            id: 'bu-arun',
            userId: 'u-arun',
            commissionType: null,
            commissionValue: null,
          },
        ];
        return team.filter((m) => where.userId.in.includes(m.userId));
      }),
    },
    commissionCategoryRate: {
      findMany: jest.fn(async ({ where }: any) => {
        expect(where.businessId).toBe('r-1');
        return categoryRates.filter((r) =>
          where.categoryId.in.includes(r.categoryId),
        );
      }),
    },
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
  return { service, store };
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

const off = (type: 'percentage' | 'fixed', value: number) => ({ type, value });

beforeEach(() => {
  categoryRates = [];
});

describe('RX-20: line discounts on a till order', () => {
  it('a 15% line discount takes a ₹2,800 blazer under the slab (5%), stored on the line', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [{ ...line('m-blazer', 1), discount: off('percentage', 15) }],
    });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      subtotal: 2380,
      lineDiscountAmount: 420,
      discountAmount: 0,
      taxAmount: 119,
      total: 2499,
    });
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxableValue: 2380,
      taxRate: 5,
    });
    const item = (order.items as unknown as OrderItem[])[0];
    expect(item.totalPrice).toBe(2800);
    expect(item.lineDiscount).toEqual({
      type: 'percentage',
      value: 15,
      amount: 420,
    });
  });

  it('the order discount is a share of the net subtotal; the line taxable values add up', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [
        { ...line('m-blazer', 1), discount: off('fixed', 200) },
        { ...line('m-tee', 2), discount: off('percentage', 5) },
      ],
      discount: { type: 'percentage', value: 10 },
    });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing.lineDiscountAmount).toBe(299.9);
    expect(pricing.subtotal).toBe(4498.1);
    expect(pricing.discountAmount).toBe(449.81);
    const taxable = pricing.taxBreakdown.items.reduce(
      (s: number, i: any) => s + i.taxableValue,
      0,
    );
    expect(Math.round(taxable * 100) / 100).toBe(4048.29);
    expect(pricing.total).toBe(
      Math.round((4048.29 + pricing.taxAmount) * 100) / 100,
    );
  });

  it('refuses a line discount above the line (400 LINE_DISCOUNT_INVALID)', async () => {
    const { service, store } = setup();
    await expect(
      create(service, {
        items: [{ ...line('m-tee', 1), discount: off('fixed', 1000) }],
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'LINE_DISCOUNT_INVALID',
        details: { lineIndex: 0, reason: 'above_line' },
      },
    });
    await expect(
      create(service, {
        items: [{ ...line('m-tee', 1), discount: off('percentage', 101) }],
      }),
    ).rejects.toMatchObject({ response: { code: 'LINE_DISCOUNT_INVALID' } });
    expect(store.orders).toHaveLength(0);
  });

  it('STAFF: line + order discounts together above 20% need a manager', async () => {
    const { service, store } = setup();
    // 10% off ₹2,800 (280) + 15% of 2,520 (378) = 658 of 2,800 = 23.5%.
    await expect(
      create(
        service,
        {
          items: [{ ...line('m-blazer', 1), discount: off('percentage', 10) }],
          discount: { type: 'percentage', value: 15 },
        },
        'staff',
      ),
    ).rejects.toMatchObject({
      response: { code: 'DISCOUNT_REQUIRES_MANAGER' },
    });
    expect(store.orders).toHaveLength(0);
    // A 15% line discount alone is within the STAFF cap.
    const { order } = await create(
      service,
      { items: [{ ...line('m-blazer', 1), discount: off('percentage', 15) }] },
      'staff',
    );
    expect((order.pricing as Record<string, any>).lineDiscountAmount).toBe(420);
  });

  it("the quote prices line discounts and shows each line's", async () => {
    const { service } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'takeaway',
      items: [
        { ...line('m-blazer', 1), discount: off('percentage', 15) },
        line('m-tee', 1),
      ],
    } as never);
    expect(quote.pricing).toMatchObject({
      subtotal: 3379,
      lineDiscountAmount: 420,
    });
    expect(quote.lines[0]).toMatchObject({
      totalPrice: 2800,
      lineDiscountAmount: 420,
      taxRate: 5,
    });
    expect(quote.lines[1].lineDiscountAmount).toBeUndefined();
  });

  it("a later round can't carry a line discount or a seller", () => {
    expect(() =>
      OrderService.roundItemsWithoutSaleFields(
        [{ menuItemId: 'm', discount: off('fixed', 1) }],
        false,
      ),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'LINE_DISCOUNT_CREATE_ONLY',
        }),
      }),
    );
    // A synced round has them dropped.
    expect(
      OrderService.roundItemsWithoutSaleFields(
        [{ menuItemId: 'm', discount: off('fixed', 1), soldBy: 'u-x' }],
        true,
      ),
    ).toEqual([{ menuItemId: 'm' }]);
    expect(
      OrderService.roundItemsWithoutSaleFields([{ menuItemId: 'm' }], false),
    ).toEqual([{ menuItemId: 'm' }]);
  });
});

describe('RX-20: salesperson and commission', () => {
  const rows = (store: {
    sideEffects: Array<{ table: string; data: any }>;
  }): any[] =>
    store.sideEffects
      .filter((e) => e.table === 'staffCommission')
      .map((e) => e.data);

  it('a plain order names nobody: no team read, no commission', async () => {
    const { service, store } = setup();
    await create(service, { items: [line('m-tee', 1)] });
    expect(store.client.businessUser.findMany).not.toHaveBeenCalled();
    expect(store.client.commissionCategoryRate.findMany).not.toHaveBeenCalled();
    expect(rows(store)).toEqual([]);
  });

  it('refuses a salesperson who is not on the team (400 SALESPERSON_INVALID)', async () => {
    const { service, store } = setup();
    await expect(
      create(service, {
        items: [line('m-tee', 1)],
        salesStaffId: 'u-stranger',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'SALESPERSON_INVALID',
        details: { userId: 'u-stranger' },
      },
    });
    await expect(
      create(service, {
        items: [{ ...line('m-tee', 1), soldBy: 'u-stranger' }],
        salesStaffId: 'u-priya',
      }),
    ).rejects.toMatchObject({ response: { code: 'SALESPERSON_INVALID' } });
    expect(store.orders).toHaveLength(0);
  });

  it("stores the salesperson; commission is a % of the line's net taxable value", async () => {
    const { service, store } = setup();
    const { order } = await create(service, {
      items: [
        { ...line('m-blazer', 1), discount: off('percentage', 15) },
        line('m-tee', 1),
      ],
      discount: { type: 'fixed', value: 100 },
      salesStaffId: 'u-priya',
    });
    expect(store.orders[0].salesStaffId).toBe('u-priya');
    const taxable = new Map<string, number>(
      (order.pricing as Record<string, any>).taxBreakdown.items.map(
        (i: any) => [i.itemId, i.taxableValue],
      ),
    );
    const items = order.items as unknown as OrderItem[];
    const written = rows(store);
    expect(written).toHaveLength(2);
    for (const [i, row] of written.entries()) {
      expect(row).toMatchObject({
        businessId: 'r-1',
        businessUserId: 'bu-priya',
        orderLineId: items[i].id,
        basisAmount: taxable.get(items[i].id),
        rateType: 'percentage',
        rateValue: 2,
        source: 'staff',
        currency: 'INR',
      });
      expect(row.amount).toBe(Math.round(taxable.get(items[i].id)! * 2) / 100);
    }
  });

  it("a line names its own seller; a category rate wins over the member's", async () => {
    categoryRates = [
      { categoryId: 'c-1', rateType: 'percentage', rateValue: 3 },
    ];
    const { service, store } = setup();
    const { order } = await create(service, {
      items: [line('m-tee', 1), { ...line('m-bag', 1), soldBy: 'u-arun' }],
      salesStaffId: 'u-priya',
    });
    const items = order.items as unknown as OrderItem[];
    expect(items[1].soldBy).toBe('u-arun');
    expect(items[0].soldBy).toBeUndefined();
    expect(
      rows(store).map((r) => [
        r.businessUserId,
        r.source,
        r.rateValue,
        r.amount,
      ]),
    ).toEqual([
      ['bu-priya', 'category', 3, 29.97],
      ['bu-arun', 'category', 3, 90],
    ]);
  });

  it('without a category rate, a member with no rate earns nothing', async () => {
    const { service, store } = setup();
    await create(service, {
      items: [line('m-tee', 1)],
      salesStaffId: 'u-arun',
    });
    expect(rows(store)).toEqual([]);
  });
});
