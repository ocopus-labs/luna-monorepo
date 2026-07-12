// OrderService imports many sibling services + barrels + ESM-only deps. Stub
// them so the unit under test loads in isolation; the price-validation path only
// needs menuService.getMenu.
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
  generateOrderNumber: () => 'ORD-TEST',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));

import { BadRequestException } from '@nestjs/common';
import { OrderService } from './order.service';

/**
 * Server-side price-validation tests (Bug 1). A client must never be able to set
 * an arbitrary price: every submitted base/modifier price is re-checked against
 * the menu fetched from the DB, and unknown/unavailable items are rejected.
 */

const aMenu = () => ({
  items: [
    {
      id: 'm-1',
      name: 'Burger',
      price: 100,
      isAvailable: true,
      modifiers: {
        sizes: [{ id: 'sz-lg', price: 20 }],
        spiceLevels: [{ id: 'sp-hot', price: 5 }],
        addOns: [{ id: 'ao-cheese', price: 10 }],
      },
    },
    { id: 'm-2', name: 'Fries', price: 40, isAvailable: false },
  ],
  modifierGroups: [],
});

const makeService = (menu: ReturnType<typeof aMenu>) => {
  const menuService = { getMenu: jest.fn().mockResolvedValue(menu) };
  const service = new OrderService(
    {} as any, // prisma
    {} as any, // orderGateway
    {} as any, // usageTrackingService
    {} as any, // tableService
    {} as any, // loyaltyService
    {} as any, // taxService
    {} as any, // inventoryService
    menuService as any,
    {} as any, // eventEmitter
    {} as any, // printService
  );
  // validateItemPrices is private; exercise it directly.
  const validate = (items: unknown) =>
    (service as any).validateItemPrices('r-1', items) as Promise<void>;
  return { validate, menuService };
};

describe('OrderService.validateItemPrices — server-side price validation (Bug 1)', () => {
  it('accepts items whose base and modifier prices match the menu', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([
        {
          menuItemId: 'm-1',
          name: 'Burger',
          basePrice: 100,
          modifiers: {
            size: { id: 'sz-lg', name: 'Large', price: 20 },
            spiceLevel: { id: 'sp-hot', name: 'Hot', price: 5 },
            addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 10 }],
          },
        },
      ]),
    ).resolves.toBeUndefined();
  });

  it('rejects a client-supplied base price that differs from the menu', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([{ menuItemId: 'm-1', name: 'Burger', basePrice: 1 }]),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an unknown menu item', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([{ menuItemId: 'does-not-exist', name: 'Ghost', basePrice: 0 }]),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an unavailable menu item', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([{ menuItemId: 'm-2', name: 'Fries', basePrice: 40 }]),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a tampered modifier (add-on) price', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([
        {
          menuItemId: 'm-1',
          name: 'Burger',
          basePrice: 100,
          modifiers: {
            addOns: [{ id: 'ao-cheese', name: 'Cheese', price: 0 }],
          },
        },
      ]),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an unknown modifier id', async () => {
    const { validate } = makeService(aMenu());
    await expect(
      validate([
        {
          menuItemId: 'm-1',
          name: 'Burger',
          basePrice: 100,
          modifiers: {
            size: { id: 'sz-unknown', name: 'XL', price: 20 },
          },
        },
      ]),
    ).rejects.toThrow(BadRequestException);
  });
});
