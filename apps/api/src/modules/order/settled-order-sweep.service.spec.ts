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

  function setup(
    rows: { id: string; businessId: string }[],
    seated: { id: string; businessId: string }[] = [],
    direct: { id: string; businessId: string }[] = [],
    takeaway: { id: string; businessId: string }[] = [],
  ) {
    const prisma = {
      order: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(
              where.createdAt
                ? takeaway
                : where.orderType === 'dine_in'
                  ? seated
                  : where.status === 'active'
                    ? direct
                    : rows,
            ),
          ),
      },
    };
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
    expect(args.where.OR).toEqual([
      { orderType: { not: 'dine_in' } },
      { tableId: null },
    ]);
    expect(args.orderBy).toEqual({ updatedAt: 'asc' });
    expect(args.take).toBe(200);
  });

  it('walks seated dine-in orders in id order across sweeps, so prepaid ones left open never starve the rest', async () => {
    const page = Array.from({ length: 200 }, (_, i) => ({
      id: `s-${String(i).padStart(3, '0')}`,
      businessId: 'r-1',
    }));
    const { sweep, prisma } = setup([], page);
    await sweep.closeSettled(NOW);
    const seatedCall = (n: number) =>
      prisma.order.findMany.mock.calls.filter(
        ([a]: any) => a.where.orderType === 'dine_in',
      )[n][0];
    expect(seatedCall(0).where).toMatchObject({
      status: 'serving',
      orderType: 'dine_in',
      tableId: { not: null },
    });
    expect(seatedCall(0).where.id).toBeUndefined();
    expect(seatedCall(0).orderBy).toEqual({ id: 'asc' });
    // A full page: the next sweep starts after its last id.
    await sweep.closeSettled(NOW);
    expect(seatedCall(1).where.id).toEqual({ gt: 's-199' });
  });

  it('closes each through the locked, idempotent settle-close, in its own business', async () => {
    const { sweep, orders } = setup([
      { id: 'o-1', businessId: 'r-1' },
      { id: 'o-2', businessId: 'r-2' },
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

  it('CQ-23 (PD-14): looks for paid takeaways the kitchen is done with, or at a business with no KDS, from the last day only', async () => {
    const { sweep, prisma, orders } = setup(
      [],
      [],
      [],
      [{ id: 't-1', businessId: 'r-1' }],
    );
    expect(await sweep.closeSettled(NOW)).toEqual(['t-1']);
    const call = prisma.order.findMany.mock.calls.find(
      ([a]: any) => a.where.createdAt,
    )[0];
    expect(call.where).toMatchObject({
      status: { in: ['active', 'preparing', 'ready'] },
      balanceDue: { lte: 0 },
      paymentStatus: { in: ['paid', 'partially_refunded'] },
      deletedAt: null,
      createdAt: { gte: new Date(NOW.getTime() - 24 * 3_600_000) },
    });
    expect(call.where.AND).toEqual([
      {
        OR: [
          { orderType: { in: ['takeaway', 'online'] } },
          { orderType: 'dine_in', tableId: null },
        ],
      },
      {
        OR: [
          { status: 'ready' },
          { business: { NOT: { enabledFeatures: { has: 'kds' } } } },
        ],
      },
    ]);
    expect(orders.closeWhenSettled).toHaveBeenCalledWith({
      businessId: 'r-1',
      orderId: 't-1',
      cause: 'settlement',
    });
  });

  it('ORD-1: looks for settled counter and service orders while active (no kitchen-done step)', async () => {
    const { sweep, prisma, orders } = setup(
      [],
      [],
      [{ id: 'c-1', businessId: 'r-1' }],
    );
    expect(await sweep.closeSettled(NOW)).toEqual(['c-1']);
    const directCall = prisma.order.findMany.mock.calls.find(
      ([a]: any) => a.where.status === 'active',
    )[0];
    expect(directCall.where).toMatchObject({
      status: 'active',
      orderType: { in: ['counter', 'service'] },
      balanceDue: { lte: 0 },
      paymentStatus: { in: ['paid', 'partially_refunded'] },
      deletedAt: null,
    });
    expect(orders.closeWhenSettled).toHaveBeenCalledWith({
      businessId: 'r-1',
      orderId: 'c-1',
      cause: 'settlement',
    });
  });
});
