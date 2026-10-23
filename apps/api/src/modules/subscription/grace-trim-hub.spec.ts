import { Prisma } from '@prisma/client';
import { SubscriptionService } from './subscription.service';

/**
 * Pricing v3 §3.8: when the grace window ends, the trim switches off what
 * the plan no longer grants and, if the business has lost `lan-hub`, clears
 * the hub flag (tills already stopped following it via `devices/keys`).
 */
function world(opts: { planSlug: string | null; grants?: string[] }) {
  const prisma = {
    restaurant: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            id: 'b-1',
            type: 'restaurant',
            enabledFeatures: ['pos', 'orders', 'menu'],
            slug: 'cafe',
          },
        ]),
      ),
      update: jest.fn(() => Promise.resolve({})),
    },
    device: { updateMany: jest.fn(() => Promise.resolve({ count: 1 })) },
    subscription: {
      findMany: jest.fn(() =>
        Promise.resolve(
          opts.planSlug
            ? [
                {
                  id: 's-1',
                  status: 'active',
                  source: 'razorpay',
                  trialEnd: null,
                  compUntil: null,
                  pastDueEndsAt: null,
                  cancelAtPeriodEnd: false,
                  currentPeriodEnd: null,
                  dodoSubscriptionId: null,
                  razorpaySubscriptionId: 'rzp',
                  pendingPlan: null,
                  plan: {
                    id: 'p',
                    slug: opts.planSlug,
                    displayName: 'P',
                    maxTeamMembers: -1,
                    maxOrdersPerMonth: -1,
                    aiMessagesPerPeriod: 0,
                    aiTrialMessages: 0,
                  },
                },
              ]
            : [],
        ),
      ),
    },
    subscriptionPlan: {
      findUnique: jest.fn(() => Promise.resolve(null)),
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
    businessFeatureGrant: {
      findMany: jest.fn(() =>
        Promise.resolve(
          (opts.grants ?? []).map((slug) => ({ slug, expiresAt: null })),
        ),
      ),
    },
  };
  return {
    prisma,
    service: new SubscriptionService(prisma as never, {} as never),
  };
}

describe('grace trim clears the LAN hub without lan-hub (pricing v3 §3.8)', () => {
  it('Growth after a Pro lapse: the hub flag goes, scoped to the business', async () => {
    const { prisma, service } = world({ planSlug: 'growth' });
    await service.handleExpiredGracePeriods(new Date('2026-10-24T10:00:00Z'));
    expect(prisma.device.updateMany).toHaveBeenCalledWith({
      where: { restaurantId: 'b-1', isHub: true },
      data: {
        isHub: false,
        hubDesignatedAt: null,
        hubDesignatedBy: null,
        hubStatus: Prisma.DbNull,
        hubStatusAt: null,
      },
    });
  });

  it('Pro keeps its hub; so does a tier:PRO comp or a lan-hub grant', async () => {
    for (const w of [
      world({ planSlug: 'pro' }),
      world({ planSlug: null, grants: ['tier:PRO'] }),
      world({ planSlug: 'starter', grants: ['lan-hub'] }),
    ]) {
      await w.service.handleExpiredGracePeriods(
        new Date('2026-10-24T10:00:00Z'),
      );
      expect(w.prisma.device.updateMany).not.toHaveBeenCalled();
    }
  });
});
