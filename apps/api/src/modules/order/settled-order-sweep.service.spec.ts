// The settle-close safety net (QA P0-1), on plain mocks: the order service's
// own close is covered in order-money.spec.ts.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('./order.service', () => ({ OrderService: class OrderService {} }));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { SettledOrderSweepService } from './settled-order-sweep.service';

describe('SettledOrderSweepService', () => {
  const NOW = new Date('2026-10-20T12:00:00.000Z');

  function setup(rows: { id: string; restaurantId: string }[]) {
    const prisma = { order: { findMany: jest.fn().mockResolvedValue(rows) } };
    const orders = { closeWhenSettled: jest.fn().mockResolvedValue(undefined) };
    const sweep = new SettledOrderSweepService(
      prisma as never,
      orders as never,
    );
    return { sweep, prisma, orders };
  }

  it('looks only at paid kitchen-done orders older than the grace, oldest first', async () => {
    const { sweep, prisma } = setup([]);
    await sweep.closeSettled(NOW);
    const args = prisma.order.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      status: 'serving',
      balanceDue: { lte: 0 },
      paymentStatus: { in: ['paid', 'partially_refunded'] },
      deletedAt: null,
      updatedAt: { lt: new Date(NOW.getTime() - 30_000) },
    });
    expect(args.orderBy).toEqual({ updatedAt: 'asc' });
    expect(args.take).toBe(200);
  });

  it('closes each through the locked, idempotent settle-close, in its own business', async () => {
    const { sweep, orders } = setup([
      { id: 'o-1', restaurantId: 'r-1' },
      { id: 'o-2', restaurantId: 'r-2' },
    ]);
    expect(await sweep.closeSettled(NOW)).toEqual(['o-1', 'o-2']);
    expect(orders.closeWhenSettled).toHaveBeenNthCalledWith(1, {
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'settlement',
    });
    expect(orders.closeWhenSettled).toHaveBeenNthCalledWith(2, {
      businessId: 'r-2',
      orderId: 'o-2',
      cause: 'settlement',
    });
  });
});
