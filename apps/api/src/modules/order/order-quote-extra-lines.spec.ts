/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
// RX-70: an estimate's hand-typed lines (`extraLines`) are priced with the
// cart by the shared engine. quoteOrder runs for real on the in-memory store
// (the order-tax-rules.spec.ts harness).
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
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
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
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => 'ORD-NEW',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import type { OrderService } from './order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

/**
 * Contracts: a typed line is in `pricing.subtotal`/`total` and the tax
 * breakdown; under a tax regime it is taxed at its own rate (and HSN),
 * under a flat rate it takes the flat rate like every other line; it is not
 * a catalog quote line; the bill discount spreads over it with the cart.
 */

const MENU = {
  items: [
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

const GST = {
  enabled: true,
  regime: 'gst_india',
  regionCode: '29',
  defaultTaxRate: 5,
};

const EXTRA = {
  id: 'manual-1',
  name: 'Installation',
  quantity: 1,
  totalPrice: 1000,
  taxRate: 12,
  taxCode: '998729',
};

function makeService(o: { regime: boolean }): OrderService {
  const settings = o.regime ? { tax: GST } : { taxRate: 10 };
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
    customer: { findFirst: jest.fn() },
  });
  const taxService = {
    getSettings: jest
      .fn()
      .mockResolvedValue(o.regime ? GST : { enabled: false }),
  };
  const menu = {
    getPricingMenu: jest.fn().mockResolvedValue(MENU),
    getMenu: jest.fn().mockResolvedValue(MENU),
  };
  return orderServiceWithPacks(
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
    menu as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
}

const dto = (extra: Record<string, unknown> = {}) =>
  ({
    orderType: 'counter',
    items: [{ menuItemId: 'm-bag', name: '', quantity: 1 }],
    ...extra,
  }) as never;

const rateOf = (pricing: any, id: string) =>
  pricing.taxBreakdown.items.find((i: any) => i.itemId === id)?.taxRate;

describe('quoteOrder with extraLines (RX-70)', () => {
  it('without extra lines: the bag alone at 18%', async () => {
    const res = await makeService({ regime: true }).quoteOrder('r-1', dto());
    expect(res.pricing).toMatchObject({
      subtotal: 3000,
      taxAmount: 540,
      total: 3540,
    });
  });

  it('under GST: the typed line is priced with the cart at its own 12%', async () => {
    const res = await makeService({ regime: true }).quoteOrder(
      'r-1',
      dto(),
      undefined,
      [EXTRA],
    );
    expect(res.pricing).toMatchObject({
      subtotal: 4000,
      taxAmount: 660,
      total: 4660,
    });
    expect(rateOf(res.pricing, 'manual-1')).toBe(12);
    expect(res.pricing.taxBreakdown?.regime).toBe('gst_india');
  });

  it('it is not a catalog quote line', async () => {
    const res = await makeService({ regime: true }).quoteOrder(
      'r-1',
      dto(),
      undefined,
      [EXTRA],
    );
    expect(res.lines.map((l) => l.menuItemId)).toEqual(['m-bag']);
  });

  it('the bill discount spreads over it with the cart', async () => {
    const res = await makeService({ regime: true }).quoteOrder(
      'r-1',
      dto({ discount: { type: 'percentage', value: 10 } }),
      { userId: 'u-1', role: 'manager' },
      [EXTRA],
    );
    // 2,700 at 18% + 900 at 12%
    expect(res.pricing).toMatchObject({
      subtotal: 4000,
      discountAmount: 400,
      taxAmount: 594,
      total: 4194,
    });
  });

  it('its line discount comes off before tax', async () => {
    const res = await makeService({ regime: true }).quoteOrder(
      'r-1',
      dto(),
      undefined,
      [{ ...EXTRA, lineDiscount: { type: 'fixed', value: 100, amount: 100 } }],
    );
    // 3,000 at 18% + 900 at 12%
    expect(res.pricing).toMatchObject({ taxAmount: 648, total: 4548 });
  });

  it('under a flat rate: the typed line takes the flat 10%, not its own 12%', async () => {
    const res = await makeService({ regime: false }).quoteOrder(
      'r-1',
      dto(),
      undefined,
      [EXTRA],
    );
    expect(res.pricing).toMatchObject({
      subtotal: 4000,
      taxAmount: 400,
      total: 4400,
    });
  });
});
