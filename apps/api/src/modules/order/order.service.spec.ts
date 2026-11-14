// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// OrderService imports many sibling services + barrels + ESM-only deps. Stub
// them so the unit under test loads in isolation; the price-validation path only
// needs menuService.getMenu.
// The daily call number has its own spec (daily-number.util.spec).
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

import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrderService, lineItemIds } from './order.service';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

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
  const menuService = {
    getPricingMenu(
      this: { getMenu: (b: string) => unknown },
      b: string,
    ): unknown {
      return this.getMenu(b);
    },
    getMenu: jest.fn().mockResolvedValue(menu),
  };
  const service = orderServiceWithPacks(
    {} as any, // prisma
    {} as any, // orderGateway
    {} as any, // usageTrackingService
    {} as any, // tableService
    {} as any, // loyaltyService
    {} as any, // taxService
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as any, // orderConsumption
    menuService as any,
    {} as any, // eventEmitter
    {} as any, // printService
  );
  // priceLines is private; exercise it directly (resolves to nothing here).
  const validate = (items: unknown, allowUnavailable?: boolean) =>
    (
      (service as any).priceLines(
        'r-1',
        items,
        allowUnavailable,
      ) as Promise<unknown>
    ).then(() => undefined);
  return { validate, menuService };
};

describe('OrderService.priceLines — server-side price validation (Bug 1)', () => {
  it('CAT-4: reads only the pricing menu of the lines (their item ids, once each)', async () => {
    const { validate, menuService } = makeService(aMenu());
    const spy = jest.spyOn(menuService, 'getPricingMenu');
    await validate([
      { menuItemId: 'm-1', name: 'Burger', basePrice: 100 },
      { menuItemId: 'm-1', name: 'Burger', basePrice: 100 },
    ]);
    expect(spy).toHaveBeenCalledWith('r-1', ['m-1']);
  });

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
        create: jest.fn().mockResolvedValue({
          id: 'ord-1',
          orderNumber: 'ORD-TEST',
          // Commission stamps `earnedAt` from this, not from the clock.
          createdAt: new Date('2026-08-04T09:30:00.000Z'),
        }),
      },
      orderItem: { createMany: jest.fn() },
      auditLog: { create: jest.fn() },
      outboxEvent: { create: jest.fn() },
      appointment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      staffCommission: { createMany: jest.fn() },
    };
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({ currency: 'INR' }),
      },
      catalogHead: { findFirst: jest.fn().mockResolvedValue(null) },
      customer: { findFirst: jest.fn().mockResolvedValue(null) },
      businessUser: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
        Promise.resolve(cb(tx)),
      ),
    };
    const service = orderServiceWithPacks(
      prisma as any,
      {} as any, // orderGateway
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
      } as any,
      {} as any, // tableService
      {} as any, // loyaltyService
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as any,
      {
        reconcile: jest
          .fn()
          .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
        checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
      } as any, // orderConsumption
      {
        getPricingMenu(
          this: { getMenu: (b: string) => unknown },
          b: string,
        ): unknown {
          return this.getMenu(b);
        },
        getMenu: jest.fn().mockResolvedValue(aMenu()),
      } as any,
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
      service.createOrder(
        'r-1',
        'u-1',
        'Priya',
        dto as any,
        undefined,
        options,
      );
    return { create, tx, prisma, service };
  };

  it('claims the appointment in the same transaction as the order', async () => {
    const { create, tx } = makeCreator();

    await create({ appointmentId: 'apt-1' });

    expect(tx.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: 'apt-1', businessId: 'r-1', orderId: null },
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
    expect(where.businessId).toBe('r-1');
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

  /**
   * Commission is written here, not by `CommissionModule`, so that a payout
   * line cannot exist without the order that produced it. The arithmetic lives
   * in `commission.calculator` and is tested there; these cover the wiring —
   * which rates get loaded, whose ids are trusted, and what lands in the row.
   */
  describe('commission', () => {
    const onCommission = (value = 40) => [
      { id: 'bu-1', commissionType: 'percentage', commissionValue: value },
    ];
    const rowsOf = (tx: { staffCommission: { createMany: jest.Mock } }) =>
      (
        tx.staffCommission.createMany.mock.calls[0] as [
          { data: Record<string, unknown>[] },
        ]
      )[0].data;

    it('writes nothing when no line names a staff member', async () => {
      // Every order a restaurant will ever place. It must not cost a query.
      const { create, tx, prisma } = makeCreator();
      await create();
      expect(prisma.businessUser.findMany).not.toHaveBeenCalled();
      expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
    });

    it('writes nothing when every entry is null', async () => {
      const { create, tx, prisma } = makeCreator();
      await create({ performedBy: [null] });
      expect(prisma.businessUser.findMany).not.toHaveBeenCalled();
      expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
    });

    it('looks the rates up inside the tenant', async () => {
      const { create, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'] });

      const [{ where }] = prisma.businessUser.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.businessId).toBe('r-1');
      expect(where.id).toEqual({ in: ['bu-1'] });
    });

    it('a removed member earns nothing on a new order (BE-TEAM-11)', async () => {
      // Removal keeps the membership row for history, so the rate lookup must
      // exclude it; the query returning nothing then drops the id, as for a
      // foreign one.
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue([]);

      await create({ performedBy: ['bu-removed'] });

      const [{ where }] = prisma.businessUser.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.status).toEqual({ not: 'removed' });
      expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
    });

    it('pays nothing to a staff id from another business', async () => {
      // The tenant-scoped query returns nothing for a foreign id. Dropping the
      // id — rather than merely leaving it rateless — is what stops a
      // per-service rate from still firing and attributing the earning to it;
      // `staff_commissions.business_user_id` has no tenant component, so
      // Postgres would take the row.
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue([]);

      await create({ performedBy: ['bu-from-another-salon'] });

      expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
    });

    it('writes the earning inside the order transaction', async () => {
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'] });

      const [row] = rowsOf(tx);
      expect(row).toMatchObject({
        businessId: 'r-1',
        businessUserId: 'bu-1',
        orderId: 'ord-1',
        itemName: 'Burger',
        basisAmount: 100,
        rateType: 'percentage',
        rateValue: 40,
        amount: 40,
        currency: 'INR',
        source: 'staff',
      });
    });

    it('stamps the order it belongs to, not the wall clock', async () => {
      // A backfill must land in the pay period the work happened in.
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'] });

      expect(rowsOf(tx)[0].earnedAt).toEqual(
        new Date('2026-08-04T09:30:00.000Z'),
      );
    });

    it('links the appointment when the order came from one', async () => {
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'], appointmentId: 'apt-1' });

      expect(rowsOf(tx)[0].appointmentId).toBe('apt-1');
    });

    it('leaves the appointment null for a till order', async () => {
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'] });

      expect(rowsOf(tx)[0].appointmentId).toBeNull();
    });

    it('takes the currency from the outlet, alongside the order', async () => {
      const { create, tx, prisma } = makeCreator();
      prisma.business.findUnique.mockResolvedValue({ currency: 'AED' });
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await create({ performedBy: ['bu-1'] });

      expect(rowsOf(tx)[0].currency).toBe('AED');
    });

    it('writes nothing for a member who is not on commission', async () => {
      const { create, tx, prisma } = makeCreator();
      prisma.businessUser.findMany.mockResolvedValue([
        { id: 'bu-1', commissionType: null, commissionValue: null },
      ]);

      await create({ performedBy: ['bu-1'] });

      expect(tx.staffCommission.createMany).not.toHaveBeenCalled();
    });

    it('lets a catalog rate override the member rate', async () => {
      const { create, tx, prisma } = makeCreator();
      const base = aMenu();
      // Spread into a fresh object rather than casting one back into the
      // narrower literal type `aMenu()` infers — the catalog carries these
      // fields, the fixture just does not declare them.
      const menu = {
        ...base,
        items: [
          { ...base.items[0], commissionType: 'flat', commissionValue: 25 },
          ...base.items.slice(1),
        ],
      };
      const service = orderServiceWithPacks(
        prisma as any,
        {} as any,
        {
          checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
        } as any,
        {} as any,
        {} as any,
        { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as any,
        {
          reconcile: jest
            .fn()
            .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
          checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
        } as any,
        {
          getPricingMenu(
            this: { getMenu: (b: string) => unknown },
            b: string,
          ): unknown {
            return this.getMenu(b);
          },
          getMenu: jest.fn().mockResolvedValue(menu),
        } as any,
        { emit: jest.fn() } as any,
        {} as any,
      );
      prisma.businessUser.findMany.mockResolvedValue(onCommission());

      await service.createOrder(
        'r-1',
        'u-1',
        'Priya',
        {
          orderType: 'dine_in',
          items: [
            { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
          ],
        } as any,
        undefined,
        { performedBy: ['bu-1'] },
      );

      const [row] = rowsOf(tx);
      expect(row.source).toBe('service');
      expect(row.amount).toBe(25);
    });
  });
});

describe('OrderService.getOrderReceipt (BE-POS-07) — tenant scoping', () => {
  it('reads the order and its payments inside this business only', async () => {
    const prisma = {
      order: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'o-1',
          orderNumber: 'ORD-1',
          invoiceNumber: null,
          orderType: 'takeaway',
          status: 'active',
          paymentStatus: 'pending',
          tableNumber: null,
          staffName: 'Asha',
          currency: 'INR',
          createdAt: new Date(),
          items: [],
          pricing: { subtotal: 0, discountAmount: 0, total: 0 },
          business: { name: 'Cafe' },
        }),
      },
      payment: { findMany: jest.fn().mockResolvedValue([]) },
      loyaltyTransaction: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = orderServiceWithPacks(
      prisma as any,
      ...(Array.from({ length: 9 }, () => ({})) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
      ]),
    );
    const { receipt } = await service.getOrderReceipt('r-1', 'o-1');
    expect(receipt.order.orderNumber).toBe('ORD-1');
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      id: 'o-1',
      businessId: 'r-1',
      deletedAt: null,
    });
    expect(prisma.payment.findMany.mock.calls[0][0].where).toEqual({
      orderId: 'o-1',
      businessId: 'r-1',
      deletedAt: null,
    });
  });

  it('another business’s order is a 404', async () => {
    const service = orderServiceWithPacks(
      { order: { findFirst: jest.fn().mockResolvedValue(null) } } as any,
      ...(Array.from({ length: 9 }, () => ({})) as [
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
        any,
      ]),
    );
    await expect(service.getOrderReceipt('r-2', 'o-1')).rejects.toThrow(
      'Order not found',
    );
  });
});

describe('lineItemIds (CAT-4 pricing menu)', () => {
  it('the distinct string item ids, in line order', () => {
    expect(
      lineItemIds([
        { menuItemId: 'b' },
        { menuItemId: 'a' },
        { menuItemId: 'b' },
        { menuItemId: 7 },
        {},
      ]),
    ).toEqual(['b', 'a']);
    expect(lineItemIds(undefined)).toEqual([]);
  });
});
