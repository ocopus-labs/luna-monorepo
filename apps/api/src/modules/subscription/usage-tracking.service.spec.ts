import { Prisma } from '@prisma/client';
import { UsageTrackingService } from './usage-tracking.service';

/**
 * Plans v2 seat limits: 2 users on Free (the owner included), unlimited on
 * every paid plan. Enforced at invite and accept through
 * `checkTeamMemberLimit` (team-invitation.service.ts).
 */
const NOW = new Date();

// Pricing v3 devices: Free 1, Starter 3, Growth and up unlimited.
const V3_DEVICES: Record<string, number> = { free: 1, starter: 3 };

const plan = (slug: string, maxTeamMembers: number) => ({
  id: `plan-${slug}`,
  slug,
  displayName: slug,
  maxTeamMembers,
  maxOrdersPerMonth: slug === 'free' ? 300 : -1,
  maxDevices: V3_DEVICES[slug] ?? -1,
  campaignEmailsPerPeriod: 0,
  priceMonthly: new Prisma.Decimal(0),
});

function service(opts: {
  rowPlan: ReturnType<typeof plan> | null;
  seats: number;
  source?: string;
  devices?: number;
  grants?: { slug: string; expiresAt: Date | null }[];
  tierPlan?: ReturnType<typeof plan> | null;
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
    subscriptionPlan: {
      findUnique: jest.fn().mockResolvedValue(free),
      findFirst: jest.fn().mockResolvedValue(opts.tierPlan ?? null),
    },
    businessFeatureGrant: {
      findMany: jest.fn().mockResolvedValue(opts.grants ?? []),
    },
    businessUser: { count: jest.fn().mockResolvedValue(opts.seats) },
    device: { count: jest.fn().mockResolvedValue(opts.devices ?? 0) },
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
      { metric: 'devices', used: 0, limit: null },
    ]);
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { timezone: true },
    });
  });
});

describe('UsageTrackingService devices (pricing v3 P2)', () => {
  it('Free allows the first device and refuses the second', async () => {
    const none = service({ rowPlan: plan('free', 2), seats: 1, source: 'free' });
    await expect(none.svc.checkDeviceLimit('biz-1')).resolves.toMatchObject({
      allowed: true,
      current: 0,
      limit: 1,
    });
    const one = service({
      rowPlan: plan('free', 2),
      seats: 1,
      source: 'free',
      devices: 1,
    });
    const res = await one.svc.checkDeviceLimit('biz-1');
    expect(res).toMatchObject({ allowed: false, current: 1, limit: 1 });
    expect(res.message).toContain('1 paired device');
    expect(res.message).toContain('includes 1');
  });

  it('Starter allows 3; Growth and up are unlimited', async () => {
    const starter = service({ rowPlan: plan('starter', -1), seats: 1, devices: 3 });
    await expect(starter.svc.checkDeviceLimit('biz-1')).resolves.toMatchObject({
      allowed: false,
      limit: 3,
    });
    for (const slug of ['growth', 'pro', 'enterprise']) {
      const { svc } = service({ rowPlan: plan(slug, -1), seats: 1, devices: 40 });
      await expect(svc.checkDeviceLimit('biz-1')).resolves.toEqual({
        allowed: true,
        current: 40,
        limit: -1,
      });
    }
  });

  it("counts only this business's shared devices that are not revoked", async () => {
    const { svc, prisma } = service({ rowPlan: plan('starter', -1), seats: 1 });
    await svc.checkDeviceLimit('biz-1');
    expect(prisma.device.count).toHaveBeenCalledWith({
      where: { restaurantId: 'biz-1', kind: 'shared', revokedAt: null },
    });
    expect(prisma.businessFeatureGrant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: 'biz-1', endedAt: null }),
      }),
    );
  });

  it('refuses to count devices without a business id (no unscoped count)', async () => {
    const { svc, prisma } = service({ rowPlan: plan('starter', -1), seats: 1 });
    await expect(svc.checkDeviceLimit('')).rejects.toThrow();
    expect(prisma.device.count).not.toHaveBeenCalled();
  });

  it("a live tier:PRO comp lends Pro's device limit to a Free business", async () => {
    const { svc } = service({
      rowPlan: plan('free', 2),
      seats: 1,
      source: 'free',
      devices: 5,
      grants: [{ slug: 'tier:PRO', expiresAt: new Date(NOW.getTime() + 86_400_000) }],
      tierPlan: plan('pro', -1),
    });
    await expect(svc.checkDeviceLimit('biz-1')).resolves.toMatchObject({
      allowed: true,
      limit: -1,
    });
  });

  it('usage reports devices against the plan limit', async () => {
    const { svc, prisma } = service({
      rowPlan: plan('starter', -1),
      seats: 2,
      devices: 2,
    });
    (prisma as any).usageRecord = {
      findUnique: jest.fn().mockResolvedValue({ ordersCount: 5 }),
    };
    const res = await svc.getBusinessUsage('biz-1', NOW);
    expect(res.usage).toContainEqual({ metric: 'devices', used: 2, limit: 3 });
  });
});
