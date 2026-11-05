/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built prisma/tx mocks are untyped */
// RX-70: converting an estimate claims it inside the order's transaction.
// The order quota and daily number have their own specs.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-11-05' }),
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

import { ConflictException } from '@nestjs/common';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

/**
 * Two managers converting the same estimate must end with one order. The
 * claim is a conditional `updateMany` (open, unconverted, this business)
 * through the order's own `tx`, after every order write, so the loser's
 * order rolls back with its failed claim.
 */

const MENU = {
  items: [{ id: 'm-1', name: 'Kettle', price: 1000, isAvailable: true }],
  categories: [],
  modifierGroups: [],
};

function makeTx(claimed: number) {
  return {
    order: {
      create: jest.fn().mockResolvedValue({
        id: 'ord-1',
        orderNumber: 'ORD-TEST',
        createdAt: new Date('2026-11-05T06:00:00.000Z'),
      }),
    },
    orderItem: { createMany: jest.fn() },
    auditLog: { create: jest.fn() },
    outboxEvent: { create: jest.fn() },
    staffCommission: { createMany: jest.fn() },
    estimate: { updateMany: jest.fn().mockResolvedValue({ count: claimed }) },
  };
}

function makeCreator(claimed = 1) {
  const tx = makeTx(claimed);
  const prisma = {
    // A retail shop: a counter sale there may stay open (estimates aren't
    // offered to food types, where a counter sale must be paid at once).
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ currency: 'INR', type: 'retail' }),
    },
    catalogHead: { findFirst: jest.fn().mockResolvedValue(null) },
    customer: { findFirst: jest.fn().mockResolvedValue(null) },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
      Promise.resolve(cb(tx)),
    ),
  };
  const consumption = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
  };
  const menu = {
    getPricingMenu: jest.fn().mockResolvedValue(MENU),
    getMenu: jest.fn().mockResolvedValue(MENU),
  };
  const service = orderServiceWithPacks(
    prisma as any,
    {} as any,
    { checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }) } as any,
    {} as any,
    {} as any,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as any,
    consumption as any,
    menu as any,
    { emit: jest.fn() } as any,
    {} as any,
  );
  const dto = {
    orderType: 'counter',
    items: [
      { menuItemId: 'm-1', name: 'Kettle', quantity: 1, basePrice: 1000 },
    ],
  };
  const create = (options?: Record<string, unknown>) =>
    service.createOrder('r-1', 'u-1', 'Meera', dto as any, undefined, options);
  return { create, tx, prisma };
}

describe('OrderService.createOrder — estimate claim (RX-70)', () => {
  it('claims an open, unconverted estimate of this business through tx', async () => {
    const { create, tx, prisma } = makeCreator();
    await create({ orderChannel: 'estimate', estimateId: 'est-1' });
    expect(tx.estimate.updateMany).toHaveBeenCalledTimes(1);
    const { where, data } = tx.estimate.updateMany.mock.calls[0][0];
    expect(where).toEqual({
      id: 'est-1',
      businessId: 'r-1',
      convertedOrderId: null,
      status: { in: ['draft', 'sent', 'accepted'] },
    });
    expect(data).toEqual({
      status: 'converted',
      convertedOrderId: 'ord-1',
      convertedAt: expect.any(Date),
      convertedBy: 'u-1',
    });
    expect(prisma).not.toHaveProperty('estimate');
  });

  it('a second conversion matches nothing: 409 ESTIMATE_ALREADY_CONVERTED', async () => {
    const { create } = makeCreator(0);
    const err = await create({ estimateId: 'est-1' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ESTIMATE_ALREADY_CONVERTED',
    });
  });

  it('the claim comes after the order writes, so a failed claim rolls them back', async () => {
    const { create, tx } = makeCreator(0);
    await create({ estimateId: 'est-1' }).catch(() => undefined);
    const claimAt = tx.estimate.updateMany.mock.invocationCallOrder[0];
    for (const writer of [tx.order.create, tx.orderItem.createMany]) {
      expect(writer.mock.invocationCallOrder[0]).toBeLessThan(claimAt);
    }
  });

  it('stamps the estimate channel on the order', async () => {
    const { create, tx } = makeCreator();
    await create({ orderChannel: 'estimate', estimateId: 'est-1' });
    expect(tx.order.create.mock.calls[0][0].data.orderChannel).toBe('estimate');
  });

  it('an estimate edited meanwhile matches nothing: the claim carries its version', async () => {
    const { create, tx } = makeCreator(0);
    const updatedAt = new Date('2026-11-04T10:00:00.000Z');
    const err = await create({
      estimateId: 'est-1',
      estimateClaim: { updatedAt, total: 1000 },
    }).catch((e: unknown) => e);
    expect(tx.estimate.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'est-1',
      businessId: 'r-1',
      updatedAt,
    });
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ESTIMATE_ALREADY_CONVERTED',
    });
  });

  it('an order priced at another total than the one confirmed rolls back (409 ESTIMATE_REPRICED)', async () => {
    const { create, tx } = makeCreator();
    const err = await create({
      estimateId: 'est-1',
      estimateClaim: { updatedAt: new Date(), total: 999 },
    }).catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ESTIMATE_REPRICED',
      details: { total: '1000.00' },
    });
    expect(tx.estimate.updateMany).not.toHaveBeenCalled();
  });

  it('touches no estimate for an ordinary order', async () => {
    const { create, tx } = makeCreator();
    await create();
    expect(tx.estimate.updateMany).not.toHaveBeenCalled();
  });
});
