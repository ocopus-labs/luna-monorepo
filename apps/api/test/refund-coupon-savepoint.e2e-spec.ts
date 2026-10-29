// CH-FX3 bug 1 against a REAL database (pos_test): the fake money db only
// records savepoint SQL, so this proves the part it can't. A coupon release
// that fails with a real SQL error (which aborts a Postgres transaction)
// while a gateway refund that already went through is recorded rolls back
// to its own savepoint: the transaction stays usable, the writes around it
// commit, and the failure is flagged `coupon.refund_release_pending`. The
// non-lenient (cash) path stays all or nothing.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/refund-coupon-savepoint.e2e-spec.ts
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { settleRefundPromotionsTx } from 'src/modules/payment/refunds';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

type Tx = Prisma.TransactionClient;

/**
 * The transaction, with a coupon table whose read runs a statement that
 * fails in Postgres (division by zero): the transaction is aborted unless a
 * savepoint is rolled back to.
 */
function withFailingCoupons(tx: Tx): Tx {
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === 'couponRedemption') {
        return {
          findMany: async () => {
            await target.$executeRawUnsafe('SELECT 1/0');
            return [];
          },
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      const bound: unknown = (value as (...a: unknown[]) => unknown).bind(
        target,
      );
      return bound;
    },
  });
}

d('CH-FX3 coupon release under a savepoint on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const orderIds = [randomUUID(), randomUUID()];
  const logger = { error: jest.fn() };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `fx3-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `FX3 ${run}`,
        slug: `fx3-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    for (const [i, id] of orderIds.entries()) {
      await prisma.order.create({
        data: {
          id,
          orderNumber: `FX3-${run}-${i}`,
          businessId,
          orderType: 'dine_in',
          customerInfo: {},
          items: [],
          pricing: { total: 100, coupon: { code: 'TEN' } },
          timestamps: {},
        },
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.order.deleteMany({ where: { businessId } });
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const input = (orderId: string, lenient: boolean) => ({
    businessId,
    order: { id: orderId, pricing: { total: 100, coupon: { code: 'TEN' } } },
    orderPaymentStatus: 'refunded',
    lenient,
  });

  it('lenient (a gateway refund already went through): rolled back to the savepoint, flagged, the rest commits', async () => {
    const orderId = orderIds[0];
    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: { staffName: 'before the settle' },
      });
      await settleRefundPromotionsTx(
        { logger },
        withFailingCoupons(tx),
        input(orderId, true),
      );
      // The transaction is still usable after the failed statement.
      await tx.order.update({
        where: { id: orderId },
        data: { paymentStatus: 'refunded' },
      });
    });
    const order = await prisma.order.findFirst({
      where: { id: orderId, businessId },
      select: { staffName: true, paymentStatus: true },
    });
    expect(order).toEqual({
      staffName: 'before the settle',
      paymentStatus: 'refunded',
    });
    const flags = await prisma.auditLog.findMany({
      where: {
        businessId,
        resourceId: orderId,
        action: 'coupon.refund_release_pending',
      },
    });
    expect(flags).toHaveLength(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Coupon release on refund deferred'),
    );
  });

  it('not lenient (cash): the failure rolls the whole transaction back', async () => {
    const orderId = orderIds[1];
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: orderId },
          data: { staffName: 'must not commit' },
        });
        await settleRefundPromotionsTx(
          { logger },
          withFailingCoupons(tx),
          input(orderId, false),
        );
      }),
    ).rejects.toThrow();
    const order = await prisma.order.findFirst({
      where: { id: orderId, businessId },
      select: { staffName: true },
    });
    expect(order?.staffName ?? null).toBeNull();
    const flags = await prisma.auditLog.count({
      where: { businessId, action: 'coupon.refund_release_pending' },
    });
    expect(flags).toBe(1);
  });
});
