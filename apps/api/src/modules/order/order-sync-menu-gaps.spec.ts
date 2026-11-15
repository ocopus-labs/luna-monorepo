jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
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
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => 'ORD-TEST',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

import { OrderService, syncMenuGaps } from './order.service';
import { priceBookOf } from 'src/lib/sync/price-book';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

/**
 * CAT-4: offline lines priced from an older revision R carry R's copy of
 * their item. Today's pricing menu holds only the lines' items as they are
 * today, so R's combo components and R's category must be read back in
 * (the full menu used to hold them): the stock walk (`oversold`) and the
 * ready-to-serve stamp read them. Prices are unaffected.
 */

const R_MENU = {
  categories: [
    { id: 'c-drinks', name: 'Drinks', isActive: true, requiresKitchen: false },
  ],
  items: [
    {
      id: 'k-meal',
      name: 'Meal',
      price: 300,
      categoryId: 'c-drinks',
      isCombo: true,
      comboComponents: [{ menuItemId: 'x-fries', quantity: 1 }],
    },
    { id: 'x-fries', name: 'Fries', price: 90, categoryId: 'c-drinks' },
  ],
  modifierGroups: [],
};

const EMPTY = {
  categories: [],
  items: [],
  modifierGroups: [],
  groups: [],
  totalCategories: 0,
  totalItems: 0,
  totalModifierGroups: 0,
  menuVersion: 1,
  revision: 2,
};

function setup() {
  const now = Date.now();
  const prisma = {
    // ML-5: a line missing from today's menu looks up its alias (none here).
    $queryRaw: jest.fn().mockResolvedValue([]),
    menuRevision: {
      findUnique: jest.fn().mockResolvedValue({
        revision: 1,
        pricing: priceBookOf(R_MENU),
        publishedAt: new Date(now - 2 * 3_600_000),
      }),
      findFirst: jest
        .fn()
        .mockResolvedValue({ publishedAt: new Date(now - 30 * 60_000) }),
    },
  };
  const menuService = {
    // Today: the meal was deleted; fries still sold; Drinks now go to the
    // kitchen.
    getPricingMenu: jest.fn((_b: string, ids: readonly string[]) =>
      Promise.resolve(
        ids.includes('x-fries')
          ? {
              ...EMPTY,
              items: [
                {
                  id: 'x-fries',
                  name: 'Fries',
                  price: 95,
                  categoryId: 'c-drinks',
                },
              ],
              categories: [
                { id: 'c-drinks', name: 'Drinks', requiresKitchen: true },
              ],
            }
          : EMPTY,
      ),
    ),
    getCategories: jest
      .fn()
      .mockResolvedValue([
        { id: 'c-drinks', name: 'Drinks', requiresKitchen: true },
      ]),
  };
  const service = orderServiceWithPacks(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    menuService as never,
    {} as never,
    {} as never,
  );
  const offline = {
    online: false,
    menuRevision: 1,
    capturedAt: new Date(now - 3_600_000),
    fields: { capturedUnitPrices: [300] },
    flags: new Set<string>(),
    notes: {},
  };
  return { service, menuService, offline };
}

describe('OrderService.priceLinesSync over the pricing menu (CAT-4)', () => {
  it("reads back R's combo components and today's categories for lines priced from R", async () => {
    const { service, menuService, offline } = setup();
    const out = await (
      service as unknown as {
        priceLinesSync: (
          b: string,
          items: unknown[],
          o: unknown,
        ) => Promise<{
          menu: {
            items: Array<{ id: string; price: number }>;
            categories: Array<{ id: string; requiresKitchen?: boolean }>;
          };
          lines: Array<{ totalPrice: number }>;
        }>;
      }
    ).priceLinesSync(
      'b-1',
      [{ menuItemId: 'k-meal', name: 'Meal', quantity: 1, basePrice: 300 }],
      offline,
    );
    // Priced from R (the meal is gone today): R's price, flagged.
    expect(out.lines[0].totalPrice).toBe(300);
    expect([...offline.flags]).toContain('item_deleted');
    expect(menuService.getPricingMenu).toHaveBeenNthCalledWith(1, 'b-1', [
      'k-meal',
    ]);
    expect(menuService.getPricingMenu).toHaveBeenNthCalledWith(2, 'b-1', [
      'x-fries',
    ]);
    // R's component is there for the stock walk, as today's copy.
    expect(out.menu.items.find((i) => i.id === 'x-fries')?.price).toBe(95);
    // A category that still exists keeps today's kitchen setting.
    expect(out.menu.categories).toEqual([
      { id: 'c-drinks', name: 'Drinks', requiresKitchen: true },
    ]);
  });

  it('takes no extra read when every line priced from today', async () => {
    const { service, menuService, offline } = setup();
    menuService.getPricingMenu.mockResolvedValue({
      ...EMPTY,
      revision: 1,
      items: [
        { id: 'x-fries', name: 'Fries', price: 90, categoryId: 'c-drinks' },
      ],
      categories: [{ id: 'c-drinks', name: 'Drinks' }],
    });
    offline.fields.capturedUnitPrices = [90];
    await (
      service as unknown as {
        priceLinesSync: (
          b: string,
          items: unknown[],
          o: unknown,
        ) => Promise<unknown>;
      }
    ).priceLinesSync(
      'b-1',
      [{ menuItemId: 'x-fries', name: 'Fries', quantity: 1, basePrice: 90 }],
      offline,
    );
    expect(menuService.getPricingMenu).toHaveBeenCalledTimes(1);
    expect(menuService.getCategories).not.toHaveBeenCalled();
  });
});

describe('syncMenuGaps', () => {
  it("looks only at R's copies: their missing components and categories", () => {
    const today = { id: 'a', categoryId: 'c-x' }; // placeholder category: ignored
    const fromR = {
      id: 'k',
      categoryId: 'c-old',
      comboComponents: [{ menuItemId: 'a' }, { menuItemId: 'z' }],
    };
    expect(
      syncMenuGaps([today, fromR], { items: [today], categories: [] }),
    ).toEqual({ itemIds: ['z'], categories: true });
    expect(syncMenuGaps([today], { items: [today], categories: [] })).toEqual({
      itemIds: [],
      categories: false,
    });
  });
});
