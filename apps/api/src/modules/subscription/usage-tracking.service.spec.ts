import { Prisma } from '@prisma/client';
import { UsageTrackingService } from './usage-tracking.service';

/**
 * Plans v2 seat limits: 2 users on Free (the owner included), unlimited on
 * every paid plan. Enforced at invite and accept through
 * `checkTeamMemberLimit` (team-invitation.service.ts).
 */
const NOW = new Date();

const plan = (slug: string, maxTeamMembers: number) => ({
  id: `plan-${slug}`,
  slug,
  displayName: slug,
  maxTeamMembers,
  maxOrdersPerMonth: slug === 'free' ? 300 : -1,
  priceMonthly: new Prisma.Decimal(0),
});

function service(opts: {
  rowPlan: ReturnType<typeof plan> | null;
  seats: number;
  source?: string;
}) {
  const free = plan('free', 2);
  const prisma = {
    subscription: {
      findMany: jest.fn().mockResolvedValue(
        opts.rowPlan
          ? [
              {
                id: 's-1',
                restaurantId: 'biz-1',
                status: 'active',
                source: opts.source ?? 'dodo',
                dodoSubscriptionId: opts.source === 'free' ? null : 'sub_1',
                cancelAtPeriodEnd: false,
                currentPeriodEnd: new Date(NOW.getTime() + 86_400_000),
                plan: opts.rowPlan,
                pendingPlan: null,
              },
            ]
          : [],
      ),
    },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(free) },
    businessUser: { count: jest.fn().mockResolvedValue(opts.seats) },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }),
    },
  };
  return { svc: new UsageTrackingService(prisma as any), prisma };
}

describe('UsageTrackingService.checkTeamMemberLimit (plans v2)', () => {
  it('Free allows the second user and refuses the third', async () => {
    const one = service({ rowPlan: plan('free', 2), seats: 1, source: 'free' });
    await expect(one.svc.checkTeamMemberLimit('biz-1')).resolves.toMatchObject({
      allowed: true,
      current: 1,
      limit: 2,
    });
    const two = service({ rowPlan: plan('free', 2), seats: 2, source: 'free' });
    const res = await two.svc.checkTeamMemberLimit('biz-1');
    expect(res).toMatchObject({ allowed: false, current: 2, limit: 2 });
    expect(res.message).toContain('2 team seats');
  });

  it('a business with no subscription row gets the Free limit', async () => {
    const { svc } = service({ rowPlan: null, seats: 2 });
    await expect(svc.checkTeamMemberLimit('biz-1')).resolves.toMatchObject({
      allowed: false,
      limit: 2,
    });
  });

  it.each(['starter', 'growth', 'pro', 'enterprise'])(
    '%s is unlimited, however many seats are used',
    async (slug) => {
      const { svc } = service({ rowPlan: plan(slug, -1), seats: 250 });
      await expect(svc.checkTeamMemberLimit('biz-1')).resolves.toEqual({
        allowed: true,
        current: 250,
        limit: -1,
      });
    },
  );

  it('the seat count excludes removed members and is scoped to the business', async () => {
    const { svc, prisma } = service({ rowPlan: plan('pro', -1), seats: 3 });
    await svc.checkTeamMemberLimit('biz-1');
    expect(prisma.businessUser.count).toHaveBeenCalledWith({
      where: { restaurantId: 'biz-1', status: { not: 'removed' } },
    });
  });
});

describe('UsageTrackingService.getBusinessUsage (plans v2)', () => {
  it('reports seats and bills with null for unlimited, in the business month', async () => {
    const { svc, prisma } = service({ rowPlan: plan('growth', -1), seats: 4 });
    (prisma as any).usageRecord = {
      findUnique: jest.fn().mockResolvedValue({ ordersCount: 120 }),
    };
    const res = await svc.getBusinessUsage('biz-1', NOW);
    expect(res.usage).toEqual([
      { metric: 'teamMembers', used: 4, limit: null },
      { metric: 'ordersPerMonth', used: 120, limit: null },
    ]);
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { timezone: true },
    });
  });
});
