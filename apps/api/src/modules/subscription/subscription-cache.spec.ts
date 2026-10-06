/**
 * The Dodo SDK and the cron-lock backend are not needed to test cache
 * invalidation; both are stubbed so the service loads in isolation.
 */
jest.mock('./dodo', () => ({ DodoService: class DodoService {} }));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { SubscriptionService } from './subscription.service';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

/**
 * M5: subscription state changes must reach the caches that embed or depend on
 * them — `biz-ctx` (embeds the owner's subscription), `biz-features` (grace
 * expiry trims features) and the API-key plan answer.
 */

const makeService = () => {
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  };
  const prisma = {
    restaurant: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'b-1', slug: 'acme', type: 'restaurant', enabledFeatures: [] },
        ]),
      update: jest.fn().mockResolvedValue({}),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue({ id: 's-1', userId: 'u-owner' }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const planService = {
    getFreePlan: jest.fn().mockResolvedValue({ id: 'p-free' }),
  };
  const service = new SubscriptionService(
    prisma as never,
    {} as never,
    planService as never,
    { resetMonthlyUsage: jest.fn() } as never,
    { get: jest.fn() } as never,
    cacheManager as never,
  );
  return { service, prisma, store };
};

describe('SubscriptionService — cache invalidation (M5)', () => {
  it('the 4 AM grace cron drops biz-features and bumps biz-ctx per business', async () => {
    const { service, store } = makeService();
    store.set(accessCacheKeys.businessFeatures('b-1'), { status: 'active' });

    await service.handleExpiredGracePeriods();

    expect(store.has(accessCacheKeys.businessFeatures('b-1'))).toBe(false);
    expect(store.get(accessCacheKeys.contextVersion('acme'))).toBe(1);
  });

  it.each([
    [
      'cancellation',
      (s: SubscriptionService) => s.handleCancellation('dodo-1'),
    ],
    ['past due', (s: SubscriptionService) => s.handlePaymentFailure('dodo-1')],
  ])(
    'a webhook %s bumps the owner’s business contexts and plan cache',
    async (_label, act) => {
      const { service, store } = makeService();
      store.set(accessCacheKeys.planFeature('api', 'b-1'), true);

      await act(service);

      expect(store.get(accessCacheKeys.contextVersion('acme'))).toBeGreaterThan(
        0,
      );
      expect(store.has(accessCacheKeys.planFeature('api', 'b-1'))).toBe(false);
    },
  );
});
