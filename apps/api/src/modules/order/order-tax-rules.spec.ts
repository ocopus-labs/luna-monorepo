/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// TAX-1: GST rate rules (the India apparel/footwear slab) on the server.
// OrderService.createOrder and quoteOrder run for real on the in-memory
// orders table (the order-aggregator.spec.ts harness), so the stamp on the
// stored pricing, the re-rated breakdown and the re-price that reads the
// stamp are proven from what the transaction writes.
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

import type { OfflineContext } from 'src/lib/sync/offline-context';
import { withTaxRules } from 'src/modules/tax/utils/order-pricing';
import { OrderService } from './order.service';
import type { OrderItem, OrderPricing } from './interfaces';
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
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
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

const create = (s: OrderService, dto: Record<string, unknown>) =>
  s.createOrder(
    'r-1',
    'u-1',
    'Owner',
    { orderType: 'takeaway', ...dto } as never,
    {
      actorRole: 'business_owner',
    },
  );

type Repricer = (existing: OrderPricing, items: OrderItem[]) => OrderPricing;
const repriceFrom = (s: OrderService): Repricer => {
  const internal = s as unknown as { repriceFrom: Repricer };
  return internal.repriceFrom.bind(s) as Repricer;
};

describe('TAX-1: the apparel slab on a till order', () => {
  it('a ₹3,200 jacket is taxed at 18% (rule), the order stamped with the rule set and now', async () => {
    const { service } = setup();
    const before = Date.now();
    const { order } = await create(service, { items: [line('m-jacket', 1)] });
    const pricing = order.pricing as Record<string, any>;

    expect(pricing).toMatchObject({
      subtotal: 3200,
      taxAmount: 576,
      total: 3776,
    });
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxRate: 18,
      taxRule: 'in-apparel-62-gt',
      components: [
        { name: 'CGST', rate: 9, amount: 288 },
        { name: 'SGST', rate: 9, amount: 288 },
      ],
    });
    expect(pricing.taxRules).toMatchObject({ set: 'in-gst', version: 1 });
    const stamp = pricing.taxContext.taxRules;
    expect(stamp).toMatchObject({ set: 'in-gst', version: 1 });
    expect(new Date(stamp.supplyAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(stamp.supplyAt).getTime()).toBeLessThanOrEqual(Date.now());
    // The line keeps the item's configured rate; the rule lives in the breakdown.
    expect((order.items as unknown as OrderItem[])[0].taxRate).toBe(5);
  });

  it('a manual 15% discount takes a ₹2,800 blazer under the slab (5%)', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [line('m-blazer', 1)],
      discount: { type: 'percentage', value: 15, reason: 'Festive' },
    });
    const pricing = order.pricing as Record<string, any>;
    expect(pricing).toMatchObject({
      discountAmount: 420,
      taxAmount: 119,
      total: 2499,
    });
    expect(pricing.taxBreakdown.items[0]).toMatchObject({
      taxableValue: 2380,
      taxRate: 5,
      taxRule: 'in-apparel-62-lte',
    });
  });

  it('per unit: 3 tees at ₹999 stay at 5%; a non-apparel line keeps its own rate', async () => {
    const { service } = setup();
    const { order } = await create(service, {
      items: [line('m-tee', 3), line('m-bag', 1)],
    });
    const items = (order.pricing as Record<string, any>).taxBreakdown.items;
    expect(items.map((i: any) => [i.taxRate, i.taxRule])).toEqual([
      [5, 'in-apparel-61-lte'],
      [18, undefined],
    ]);
  });

  it('the quote shows the charged rate on each line', async () => {
    const { service } = setup();
    const quote = await service.quoteOrder('r-1', {
      orderType: 'takeaway',
      items: [line('m-jacket', 1), line('m-tee', 1)],
    } as never);
    expect(quote.lines.map((l) => l.taxRate)).toEqual([18, 5]);
    // CQ-6A: the rule that set the rate, so the till can say why.
    expect(quote.lines.map((l) => l.taxRule)).toEqual([
      'in-apparel-62-gt',
      'in-apparel-61-lte',
    ]);
    expect(quote.pricing.taxAmount).toBe(625.96); // 576 + 2 × 24.98 (CGST/SGST rounded per head)
    expect(quote.pricing.taxContext?.taxRules).toMatchObject({ set: 'in-gst' });
  });

  it('a re-price reads the order stamp, not today: an order dated 20 Sep 2025 keeps the configured rate', async () => {
    const { service } = setup();
    const { order } = await create(service, { items: [line('m-jacket', 1)] });
    const stored = order.pricing as unknown as OrderPricing;
    const items = order.items as unknown as OrderItem[];

    // Same order, re-priced (e.g. a line added): the stamp is kept, money too.
    const again = repriceFrom(service)(stored, items);
    expect(again.taxAmount).toBe(576);
    expect(again.taxContext).toEqual(stored.taxContext);

    // An order whose stamp predates the slab re-prices without it.
    const old: OrderPricing = {
      ...stored,
      taxContext: withTaxRules(
        { ...stored.taxContext!, taxRules: undefined },
        '2025-09-21T18:29:59.000Z',
      ),
    };
    const oldPriced = repriceFrom(service)(old, items);
    expect(oldPriced.taxAmount).toBe(160);
    expect(oldPriced.taxRules).toBeUndefined();

    // A pre-TAX-1 order (no stamp) re-prices exactly as before.
    const legacy: OrderPricing = {
      ...stored,
      taxContext: { ...stored.taxContext!, taxRules: undefined },
    };
    expect(repriceFrom(service)(legacy, items).taxAmount).toBe(160);
  });

  it('a re-price after a discount can move the piece across the slab both ways', async () => {
    const { service } = setup();
    const { order } = await create(service, { items: [line('m-blazer', 1)] });
    const stored = order.pricing as unknown as OrderPricing;
    const items = order.items as unknown as OrderItem[];
    expect(stored.taxAmount).toBe(504); // 18% of 2,800
    const discounted = repriceFrom(service)(
      { ...stored, discountType: 'fixed', discountValue: 301 },
      items,
    );
    expect(discounted.taxBreakdown!.items[0].taxRate).toBe(5); // 2,499 a piece
    expect(discounted.taxAmount).toBe(124.96); // 62.475 → 62.48 per head
    const smaller = repriceFrom(service)(
      { ...stored, discountType: 'fixed', discountValue: 299 },
      items,
    );
    expect(smaller.taxBreakdown!.items[0].taxRate).toBe(18); // 2,501 a piece
  });
});

describe('TAX-1: the supply instant of an offline capture', () => {
  const offline = (over: Partial<OfflineContext>): OfflineContext =>
    ({
      online: false,
      flags: new Set(),
      capturedAt: new Date('2026-10-20T10:00:00Z'),
      grant: {
        issuedAt: new Date('2026-10-19T10:00:00Z'),
        expiresAt: new Date('2026-10-26T10:00:00Z'),
        claims: {},
      },
      ...over,
    }) as unknown as OfflineContext;

  it('a capture inside the grant is trusted', () => {
    expect(OrderService.trustedCaptureAt(offline({}))).toEqual(
      new Date('2026-10-20T10:00:00Z'),
    );
  });

  it('online, a suspect clock, before the grant or in the future: not trusted (now is used)', () => {
    expect(OrderService.trustedCaptureAt(undefined)).toBeNull();
    expect(OrderService.trustedCaptureAt(offline({ online: true }))).toBeNull();
    expect(
      OrderService.trustedCaptureAt(
        offline({ flags: new Set(['clock_suspect']) as never }),
      ),
    ).toBeNull();
    expect(
      OrderService.trustedCaptureAt(
        offline({ capturedAt: new Date('2025-09-20T10:00:00Z') }),
      ),
    ).toBeNull();
    expect(
      OrderService.trustedCaptureAt(
        offline({ capturedAt: new Date(Date.now() + 86_400_000) }),
      ),
    ).toBeNull();
    expect(
      OrderService.trustedCaptureAt(offline({ grant: undefined })),
    ).toBeNull();
  });
});
