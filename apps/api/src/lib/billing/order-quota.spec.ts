import { consumeOrderQuota, ONLINE_ORDER_LIMIT_MESSAGE } from './order-quota';
import { platformMonthRange } from './period';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * The Free order limit, counted inside the order transaction (BE-PA-08,
 * BE-PA-20). Money path: mandatory tests.
 */
const NOW = new Date('2026-10-20T10:00:00Z');

function setup(plan: 'free' | 'pro' | null, used = 0) {
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, PLANS.pro],
    restaurant: [seedBusiness('biz-1')],
    subscription: plan
      ? [
          {
            id: 's1',
            restaurantId: 'biz-1',
            billingUserId: 'u',
            planId: `plan-${plan}`,
            status: 'active',
            source: plan === 'free' ? 'free' : 'dodo',
            dodoSubscriptionId: plan === 'free' ? null : 'sub_1',
            currentPeriodEnd: new Date('2026-11-20'),
            createdAt: NOW,
          },
        ]
      : [],
  });
  if (used) {
    const { start, end } = platformMonthRange(NOW);
    db.tables.usageRecord.push({
      id: 'u1',
      restaurantId: 'biz-1',
      periodStart: start,
      periodEnd: end,
      ordersCount: used,
    });
  }
  return db;
}

const count = (db: ReturnType<typeof setup>) =>
  db.tables.usageRecord.reduce((n: number, r: any) => n + r.ordersCount, 0);

describe('consumeOrderQuota', () => {
  it('counts an order and creates the month row on first use', async () => {
    const db = setup('free');
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).resolves.toEqual({ used: 1, limit: 100 });
    expect(db.tables.usageRecord).toHaveLength(1);
  });

  it('the 101st Free order is refused with PLAN_LIMIT_REACHED and nothing is counted', async () => {
    const db = setup('free', 100);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).rejects.toMatchObject({
      response: {
        code: 'PLAN_LIMIT_REACHED',
        details: {
          metric: 'ordersPerMonth',
          limit: 100,
          used: 100,
          businessId: 'biz-1',
        },
      },
    });
    expect(count(db)).toBe(100);
  });

  it('with no subscription row the Free limit applies (it used to allow everything)', async () => {
    const db = setup(null, 100);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_LIMIT_REACHED' },
    });
  });

  it('concurrent 100th and 101st orders on Free: exactly one succeeds', async () => {
    const db = setup('free', 99);
    const results = await Promise.allSettled([
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect(count(db)).toBe(100);
    // The guard is the conditional UPDATE, not a read-then-write.
    expect(db.usageRecord.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ordersCount: { lt: 100 } }),
      }),
    );
  });

  it('an unlimited plan (-1) still counts, with no limit in the WHERE', async () => {
    const db = setup('pro', 5000);
    await expect(
      consumeOrderQuota(db as any, 'biz-1', { now: NOW }),
    ).resolves.toEqual({ used: 5001, limit: -1 });
    const where = db.usageRecord.updateMany.mock.calls[0][0].where;
    expect(where.ordersCount).toBeUndefined();
  });

  it('online and QR callers get the customer-safe copy, without plan details', async () => {
    const db = setup('free', 100);
    const err = await consumeOrderQuota(db as any, 'biz-1', {
      now: NOW,
      channel: 'online',
    }).catch((e) => e);
    expect(err.response).toEqual({
      code: 'PLAN_LIMIT_REACHED',
      message: ONLINE_ORDER_LIMIT_MESSAGE,
    });
  });

  it('the month turns at 00:00 IST, not UTC or server time', async () => {
    // 31 Oct 18:29:59Z = 23:59:59 IST (October); 18:30:00Z = 00:00 IST 1 Nov.
    const oct = platformMonthRange(new Date('2026-10-31T18:29:59Z'));
    const nov = platformMonthRange(new Date('2026-10-31T18:30:00Z'));
    expect(oct.start.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(oct.end.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(nov.start.toISOString()).toBe('2026-10-31T18:30:00.000Z');

    const db = setup('free', 100);
    // A full October doesn't block the first order of November.
    await expect(
      consumeOrderQuota(db as any, 'biz-1', {
        now: new Date('2026-10-31T18:30:00Z'),
      }),
    ).resolves.toEqual({ used: 1, limit: 100 });
  });
});
