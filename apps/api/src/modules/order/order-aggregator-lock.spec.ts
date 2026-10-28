/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// AG-02: an app (Swiggy/Zomato) order is paid to the app as it is placed, at
// what the app sold. Every route that would change its lines, discount,
// promotions or table refuses it with 409 AGGREGATOR_ORDER_LOCKED and writes
// nothing; cancelling a line re-prices it with no GST; the last line can't go
// while the app's money is held; and the order can never be deleted.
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
  generateOrderNumber: () => 'ORD-X',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { OrderService } from './order.service';
import { priceOrder } from 'src/modules/tax/utils/order-pricing';
import type { OrderItem, OrderPricing } from './interfaces';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const ECOM = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
  orderTaxRegime: 'ecom_9_5' as const,
};

const items: OrderItem[] = [
  {
    id: 'l1',
    menuItemId: 'm-1',
    name: 'Biryani',
    quantity: 1,
    basePrice: 300,
    totalPrice: 300,
    status: 'pending',
    taxRate: 0,
  } as OrderItem,
  {
    id: 'l2',
    menuItemId: 'm-2',
    name: 'Kebab',
    quantity: 1,
    basePrice: 200,
    totalPrice: 200,
    status: 'pending',
    taxRate: 0,
  } as OrderItem,
];

const appOrder = (over: Record<string, unknown> = {}) => ({
  id: 'o-app',
  businessId: 'r-1',
  orderNumber: 'ORD-APP',
  orderSource: 'aggregator',
  channel: 'swiggy',
  externalOrderId: '4521',
  taxRegime: 'ecom_9_5',
  orderType: 'delivery',
  status: 'active',
  paymentStatus: 'paid',
  balanceDue: 0,
  invoiceNumber: null,
  tableId: null,
  customerId: null,
  items: JSON.parse(JSON.stringify(items)),
  pricing: priceOrder({
    lines: items.map((i) => ({
      id: i.id,
      name: i.name,
      amount: i.totalPrice,
      taxRate: 0,
    })),
    tax: ECOM,
  }),
  timestamps: {},
  auditTrail: [],
  deletedAt: null,
  ...over,
});

function setup(order = appOrder(), other?: Record<string, unknown>) {
  const writes: string[] = [];
  const write = (name: string) =>
    jest.fn(() => {
      writes.push(name);
      return Promise.resolve({ count: 1 });
    });
  const prisma: Record<string, any> = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: order.id }]),
    order: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          where.id === order.id ? order : where.id === other?.id ? other : null,
        ),
      ),
      update: write('order.update'),
      updateMany: write('order.updateMany'),
      create: write('order.create'),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'p-app',
          orderId: order.id,
          businessId: 'r-1',
          method: 'aggregator',
          status: 'completed',
          amount: 500,
          refunds: [],
          deletedAt: null,
        },
      ]),
    },
    auditLog: { create: write('auditLog.create') },
    table: { updateMany: write('table.updateMany') },
  };
  prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => cb(prisma));
  const menu = {
    getPricingMenu(
      this: { getMenu: (b: string) => unknown },
      b: string,
    ): unknown {
      return this.getMenu(b);
    },
    getMenu: jest.fn().mockResolvedValue({
      items: [
        {
          id: 'm-1',
          name: 'Biryani',
          price: 300,
          isAvailable: true,
          categoryId: 'c',
        },
      ],
      categories: [{ id: 'c', requiresKitchen: true }],
      modifierGroups: [],
    }),
  };
  const tables = {
    findByIdOrFail: jest
      .fn()
      .mockResolvedValue({ id: 't-2', status: 'available', tableNumber: '2' }),
  };
  const service = orderServiceWithPacks(
    prisma as never,
    {} as never,
    {} as never,
    tables as never,
    {} as never,
    {} as never,
    { checkLines: jest.fn().mockResolvedValue({ overridden: [] }) } as never,
    menu as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  return { service, prisma, writes };
}

const manager = { role: 'manager', userId: 'u-1' };

async function lockedCode(
  run: () => Promise<unknown>,
): Promise<string | undefined> {
  const err = await run().catch((e: unknown) => e);
  return (err as { getResponse?: () => { code?: string } })?.getResponse?.()
    ?.code;
}

describe('app orders are locked against edits (wired, not just the helper)', () => {
  const cases: Array<[string, (s: OrderService) => Promise<unknown>]> = [
    [
      'addItemsToOrder',
      (s) =>
        s.addItemsToOrder(
          'r-1',
          'o-app',
          'u-1',
          {
            items: [
              {
                menuItemId: 'm-1',
                name: 'Biryani',
                quantity: 1,
                basePrice: 300,
              },
            ],
          } as never,
          manager,
        ),
    ],
    [
      'updateItemQuantity',
      (s) =>
        s.updateItemQuantity(
          'r-1',
          'o-app',
          'u-1',
          { itemId: 'l1', quantity: 3 } as never,
          manager,
        ),
    ],
    [
      'removeItemFromOrder',
      (s) => s.removeItemFromOrder('r-1', 'o-app', 'u-1', 'l1', manager),
    ],
    [
      'applyDiscount',
      (s) =>
        s.applyDiscount(
          'r-1',
          'o-app',
          'u-1',
          { discount: { type: 'percentage', value: 10 } } as never,
          manager,
        ),
    ],
    [
      'setOrderCoupon',
      (s) => s.setOrderCoupon('r-1', 'o-app', 'u-1', { code: 'SAVE' } as never),
    ],
    [
      'setLoyaltyRedemption',
      (s) =>
        s.setLoyaltyRedemption('r-1', 'o-app', 'u-1', { points: 10 } as never),
    ],
    [
      'splitOrder',
      (s) =>
        s.splitOrder('r-1', 'o-app', 'u-1', 'Cashier', {
          itemIds: ['l1'],
          targetTableId: 't-2',
        } as never),
    ],
    [
      'transferOrder',
      (s) =>
        s.transferOrder('r-1', 'o-app', 'u-1', {
          targetTableId: 't-2',
        } as never),
    ],
  ];

  it.each(cases)(
    '%s → 409 AGGREGATOR_ORDER_LOCKED, nothing written',
    async (_name, run) => {
      const { service, writes } = setup();
      expect(await lockedCode(() => run(service))).toBe(
        'AGGREGATOR_ORDER_LOCKED',
      );
      expect(writes).toEqual([]);
    },
  );

  it('mergeOrders refuses an app order on either side', async () => {
    const dineIn = {
      ...appOrder(),
      id: 'o-dine',
      orderSource: 'pos',
      channel: null,
      taxRegime: 'regular',
    };
    for (const [target, source] of [
      ['o-app', 'o-dine'],
      ['o-dine', 'o-app'],
    ]) {
      const { service, writes } = setup(appOrder(), dineIn);
      expect(
        await lockedCode(() =>
          service.mergeOrders('r-1', target, 'u-1', {
            sourceOrderId: source,
          } as never),
        ),
      ).toBe('AGGREGATOR_ORDER_LOCKED');
      expect(writes).toEqual([]);
    }
  });

  it('a till order is not refused by the lock', async () => {
    const { service } = setup(
      appOrder({
        orderSource: 'pos',
        channel: null,
        taxRegime: 'regular',
        paymentStatus: 'pending',
      }),
    );
    expect(
      await lockedCode(() =>
        service.updateItemQuantity('r-1', 'o-app', 'u-1', {
          itemId: 'l1',
          quantity: 2,
        } as never),
      ),
    ).not.toBe('AGGREGATOR_ORDER_LOCKED');
  });
});

describe('cancelling lines on an app order', () => {
  it('re-prices the rest with no GST and no service charge', () => {
    const { service } = setup();
    const order = appOrder();
    const reprice = (
      service as unknown as {
        repriceFrom: (p: OrderPricing, i: OrderItem[]) => OrderPricing;
      }
    ).repriceFrom.bind(service);
    const after = reprice(order.pricing as OrderPricing, [items[0]]);
    expect(after).toMatchObject({
      subtotal: 300,
      taxAmount: 0,
      serviceCharge: 0,
      total: 300,
    });
    expect(after.taxContext).toMatchObject({ orderTaxRegime: 'ecom_9_5' });
  });

  it('the last line needs the app payment refunded first (REFUND_REQUIRED), nothing written', async () => {
    const order = appOrder({
      items: [{ ...items[0] }],
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Biryani', amount: 300, taxRate: 0 }],
        tax: ECOM,
      }),
    });
    const { service, writes } = setup(order);
    expect(
      await lockedCode(() =>
        service.cancelItem(
          'r-1',
          'o-app',
          'u-1',
          'l1',
          { reason: 'out_of_stock' } as never,
          manager,
        ),
      ),
    ).toBe('REFUND_REQUIRED');
    expect(writes).toEqual([]);
  });

  it.each([
    ['INR', 'INR 500.00'],
    ['JPY', 'JPY 500'],
  ])(
    'CH-6b: the last-line message names the money held in %s digits (moneyText)',
    async (currency, text) => {
      const order = appOrder({
        currency,
        items: [{ ...items[0] }],
        pricing: priceOrder({
          lines: [{ id: 'l1', name: 'Biryani', amount: 300, taxRate: 0 }],
          tax: ECOM,
        }),
      });
      const { service } = setup(order);
      const err = await service
        .cancelItem(
          'r-1',
          'o-app',
          'u-1',
          'l1',
          { reason: 'out_of_stock' } as never,
          manager,
        )
        .catch((e: unknown) => e);
      const body = (
        err as { getResponse: () => { message: string } }
      ).getResponse();
      expect(body.message).toContain(`has ${text} paid on it`);
    },
  );
});

describe('an app order stays in the records', () => {
  it('deleting it is refused, even with no payment on it', async () => {
    const { service, prisma, writes } = setup(
      appOrder({ status: 'cancelled' }),
    );
    prisma.payment.findMany.mockResolvedValue([]);
    expect(
      await lockedCode(() => service.softDelete('r-1', 'o-app', 'u-1')),
    ).toBe('ORDER_HAS_PAYMENTS');
    expect(writes).toEqual([]);
  });
});
