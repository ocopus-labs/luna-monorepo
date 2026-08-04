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

import { BadRequestException, ConflictException } from '@nestjs/common';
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
  categories: [],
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
  const validate = (items: unknown, allowUnavailable?: boolean) =>
    (service as any).validateItemPrices(
      'r-1',
      items,
      allowUnavailable,
    ) as Promise<void>;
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

  /**
   * The one exemption, for appointment checkout. An unavailable service means
   * "do not let anyone book this now" — it cannot also mean "never invoice the
   * appointment where it was performed yesterday".
   */
  describe('allowUnavailableItems', () => {
    it('bills an unavailable item when the caller opts in', async () => {
      const { validate } = makeService(aMenu());
      await expect(
        validate([{ menuItemId: 'm-2', name: 'Fries', basePrice: 40 }], true),
      ).resolves.toBeUndefined();
    });

    it('still rejects a tampered price on that item', async () => {
      // Availability is lifted; the price check is not. Nothing about work
      // already performed makes a wrong price right.
      const { validate } = makeService(aMenu());
      await expect(
        validate([{ menuItemId: 'm-2', name: 'Fries', basePrice: 1 }], true),
      ).rejects.toThrow(BadRequestException);
    });

    it('still rejects an item that is not in the catalog', async () => {
      const { validate } = makeService(aMenu());
      await expect(
        validate([{ menuItemId: 'gone', name: 'Ghost', basePrice: 0 }], true),
      ).rejects.toThrow(BadRequestException);
    });
  });
});

/**
 * The appointment link, and why it lives inside the order transaction.
 *
 * `Appointment.orderId` is unique, so two tills checking the same appointment
 * out at once must end with one order. Writing the link after the commit would
 * leave the loser holding a real order — with real money on it — attached to
 * nothing.
 */
describe('OrderService.createOrder — appointment checkout', () => {
  const makeCreator = () => {
    const tx = {
      order: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'ord-1', orderNumber: 'ORD-TEST' }),
      },
      orderItem: { createMany: jest.fn() },
      auditLog: { create: jest.fn() },
      outboxEvent: { create: jest.fn() },
      appointment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({ currency: 'INR' }),
      },
      menuItem: { findFirst: jest.fn().mockResolvedValue(null) },
      customer: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
        Promise.resolve(cb(tx)),
      ),
    };
    const service = new OrderService(
      prisma as any,
      {} as any, // orderGateway
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
      } as any,
      {} as any, // tableService
      {} as any, // loyaltyService
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as any,
      {} as any, // inventoryService
      { getMenu: jest.fn().mockResolvedValue(aMenu()) } as any,
      { emit: jest.fn() } as any,
      {} as any, // printService
    );
    const dto = {
      orderType: 'dine_in' as const,
      items: [
        { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
      ],
    };
    const create = (options?: Record<string, unknown>) =>
      service.createOrder('r-1', 'u-1', 'Priya', dto as any, undefined, options);
    return { create, tx, prisma };
  };

  it('claims the appointment in the same transaction as the order', async () => {
    const { create, tx } = makeCreator();

    await create({ appointmentId: 'apt-1' });

    expect(tx.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: 'apt-1', restaurantId: 'r-1', orderId: null },
      data: { orderId: 'ord-1' },
    });
  });

  it('scopes the claim by tenant, not by appointment id alone', async () => {
    // The id arrives from another service. That does not make it this
    // business's id until a query says so.
    const { create, tx } = makeCreator();
    await create({ appointmentId: 'apt-1' });
    const [{ where }] = tx.appointment.updateMany.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(where.restaurantId).toBe('r-1');
  });

  it('takes the whole order down when the claim matches no rows', async () => {
    // A second checkout of the same appointment: `orderId` is no longer null,
    // so nothing matches. Throwing rolls the order back with it.
    const { create, tx } = makeCreator();
    tx.appointment.updateMany.mockResolvedValue({ count: 0 });

    await expect(create({ appointmentId: 'apt-1' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('claims last, so nothing is written after it fails', async () => {
    const { create, tx } = makeCreator();
    tx.appointment.updateMany.mockResolvedValue({ count: 0 });

    await create({ appointmentId: 'apt-1' }).catch(() => undefined);

    const claimOrder = tx.appointment.updateMany.mock.invocationCallOrder[0];
    for (const writer of [
      tx.order.create,
      tx.orderItem.createMany,
      tx.auditLog.create,
      tx.outboxEvent.create,
    ]) {
      expect(writer.mock.invocationCallOrder[0]).toBeLessThan(claimOrder);
    }
  });

  it('touches no appointment when the caller did not name one', async () => {
    const { create, tx } = makeCreator();
    await create();
    expect(tx.appointment.updateMany).not.toHaveBeenCalled();
  });

  describe('provenance', () => {
    const dataOf = (tx: { order: { create: jest.Mock } }) =>
      (tx.order.create.mock.calls[0] as [{ data: Record<string, unknown> }])[0]
        .data;

    it('stamps the source and channel a service caller supplies', async () => {
      const { create, tx } = makeCreator();
      await create({
        orderSource: 'appointment',
        orderChannel: 'appointment',
      });
      const data = dataOf(tx);
      expect(data.orderSource).toBe('appointment');
      expect(data.orderChannel).toBe('appointment');
    });

    it('leaves the column defaults alone for an ordinary till order', async () => {
      // `orderSource` defaults to `pos` in the schema. Writing `undefined`
      // explicitly would be a different thing from not writing it at all.
      const { create, tx } = makeCreator();
      await create();
      const data = dataOf(tx);
      expect('orderSource' in data).toBe(false);
      expect('orderChannel' in data).toBe(false);
    });
  });
});
