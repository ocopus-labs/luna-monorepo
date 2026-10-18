import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  type AccessCache,
  assertBusinessPubliclyUsable,
  invalidateOwnerBusinesses,
  accessCacheKeys,
  invalidateBusinessAccess,
  invalidateBusinessBilling,
  invalidateFranchiseAccess,
  invalidateMemberAccess,
  invalidateUserAccess,
  loadBusinessAccessState,
  loadCachedMembership,
} from './access-cache.util';

/**
 * The shared invalidation helpers (IDT-10).
 *
 * A real Map-backed store, so "the entry is gone" is observed rather than
 * inferred from a spy's arguments.
 */
const makeCache = () => {
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  } as unknown as AccessCache & {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
  };
  return { store, cache };
};

const makePrisma = (opts: {
  slug?: string;
  franchiseId?: string | null;
  members?: string[];
  franchiseMembers?: string[];
  franchiseBusinesses?: { id: string; slug: string }[];
  userMemberships?: string[];
  userFranchises?: string[];
}) => ({
  restaurant: {
    findUnique: jest.fn().mockResolvedValue({
      slug: opts.slug ?? 'acme',
      franchiseId: opts.franchiseId ?? null,
    }),
    findMany: jest.fn(({ select }: { select: Record<string, boolean> }) =>
      Promise.resolve(
        (opts.franchiseBusinesses ?? []).map((b) =>
          select.slug ? { slug: b.slug } : { id: b.id },
        ),
      ),
    ),
  },
  businessUser: {
    findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        where.userId
          ? (opts.userMemberships ?? []).map((restaurantId) => ({
              restaurantId,
            }))
          : (opts.members ?? []).map((userId) => ({ userId })),
      ),
    ),
  },
  franchiseUser: {
    findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        where.userId
          ? (opts.userFranchises ?? []).map((franchiseId) => ({
              franchiseId,
            }))
          : (opts.franchiseMembers ?? []).map((userId) => ({ userId })),
      ),
    ),
  },
});

const fill = (store: Map<string, unknown>, keys: string[]) => {
  for (const k of keys) store.set(k, { role: 'manager' });
};

describe('invalidateMemberAccess', () => {
  it('drops the member’s access entry and switcher list, and bumps biz-ctx', async () => {
    const { store, cache } = makeCache();
    const prisma = makePrisma({ slug: 'acme' });
    fill(store, [
      accessCacheKeys.membership('u-1', 'b-1'),
      accessCacheKeys.userBusinesses('u-1'),
      accessCacheKeys.membership('u-2', 'b-1'),
    ]);

    await invalidateMemberAccess(cache, prisma as never, 'u-1', 'b-1');

    expect(store.has(accessCacheKeys.membership('u-1', 'b-1'))).toBe(false);
    expect(store.has(accessCacheKeys.userBusinesses('u-1'))).toBe(false);
    // Another member's entry is untouched.
    expect(store.has(accessCacheKeys.membership('u-2', 'b-1'))).toBe(true);
    expect(store.get(accessCacheKeys.contextVersion('acme'))).toBe(1);
  });

  it('never throws when the cache is down', async () => {
    const cache = {
      get: jest.fn().mockRejectedValue(new Error('down')),
      set: jest.fn().mockRejectedValue(new Error('down')),
      del: jest.fn().mockRejectedValue(new Error('down')),
    } as unknown as AccessCache;
    await expect(
      invalidateMemberAccess(cache, makePrisma({}) as never, 'u-1', 'b-1'),
    ).resolves.toBeUndefined();
  });
});

describe('invalidateBusinessAccess', () => {
  it('drops every direct and franchise member, plus the status entry', async () => {
    const { store, cache } = makeCache();
    const prisma = makePrisma({
      franchiseId: 'f-1',
      members: ['u-1', 'u-2'],
      franchiseMembers: ['u-3'],
    });
    fill(store, [
      accessCacheKeys.membership('u-1', 'b-1'),
      accessCacheKeys.membership('u-2', 'b-1'),
      accessCacheKeys.membership('u-3', 'b-1'),
      accessCacheKeys.userBusinesses('u-2'),
      accessCacheKeys.businessFeatures('b-1'),
    ]);

    await invalidateBusinessAccess(cache, prisma as never, 'b-1');

    expect(
      [...store.keys()].filter((k) => !k.startsWith('biz-ctx-ver')),
    ).toEqual([]);
  });

  it('includes a franchise the business has just left', async () => {
    const { cache } = makeCache();
    const prisma = makePrisma({ franchiseId: null, franchiseMembers: ['u-3'] });

    await invalidateBusinessAccess(cache, prisma as never, 'b-1', {
      franchiseIds: ['f-old'],
    });

    expect(prisma.franchiseUser.findMany).toHaveBeenCalledWith({
      where: { franchiseId: { in: ['f-old'] } },
      select: { userId: true },
    });
    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership('u-3', 'b-1'),
    );
  });
});

describe('invalidateFranchiseAccess', () => {
  it('drops each named user at every location of the franchise', async () => {
    const { cache } = makeCache();
    const prisma = makePrisma({
      franchiseBusinesses: [
        { id: 'b-1', slug: 'one' },
        { id: 'b-2', slug: 'two' },
      ],
    });

    await invalidateFranchiseAccess(cache, prisma as never, 'f-1', {
      userIds: ['u-9'],
    });

    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership('u-9', 'b-1'),
    );
    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership('u-9', 'b-2'),
    );
    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.userBusinesses('u-9'),
    );
  });
});

describe('invalidateUserAccess', () => {
  it('covers direct memberships and franchise-reached locations', async () => {
    const { cache } = makeCache();
    const prisma = makePrisma({
      userMemberships: ['b-1'],
      userFranchises: ['f-1'],
      franchiseBusinesses: [{ id: 'b-2', slug: 'two' }],
    });

    await invalidateUserAccess(cache, prisma as never, 'u-1');

    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership('u-1', 'b-1'),
    );
    expect(cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership('u-1', 'b-2'),
    );
  });
});

describe('cached reads', () => {
  it('loadBusinessAccessState treats a pre-status entry as a miss', async () => {
    const { store, cache } = makeCache();
    store.set(accessCacheKeys.businessFeatures('b-1'), {
      enabledFeatures: ['pos'],
      featureGraceExpiresAt: null,
    });
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          enabledFeatures: ['pos'],
          featureGraceExpiresAt: null,
          status: 'suspended',
        }),
      },
      subscription: { findMany: jest.fn().mockResolvedValue([]) },
      subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    const state = await loadBusinessAccessState(cache, prisma as never, 'b-1');
    // The plan tier rides in the same entry (D7); no row → FREE.
    expect(state.tier).toBe('FREE');

    expect(state.status).toBe('suspended');
    expect(prisma.restaurant.findUnique).toHaveBeenCalledTimes(1);
  });

  it('the state carries the order limit and the business type (perf PR 2); a billing change refreshes them', async () => {
    const { cache } = makeCache();
    const plan = (max: number) => ({
      id: `p-${max}`,
      slug: max === -1 ? 'pro' : 'free',
      displayName: max === -1 ? 'Pro' : 'Free',
      maxTeamMembers: 2,
      maxOrdersPerMonth: max,
      aiMessagesPerPeriod: 0,
      aiTrialMessages: 0,
    });
    let free = plan(300);
    const prisma = {
      restaurant: {
        findUnique: jest.fn().mockResolvedValue({
          enabledFeatures: ['pos'],
          featureGraceExpiresAt: null,
          status: 'active',
          type: 'cafe',
          slug: 'b-1',
        }),
      },
      subscription: { findMany: jest.fn().mockResolvedValue([]) },
      subscriptionPlan: {
        findUnique: jest.fn(async () => free),
        findFirst: jest.fn(async () => free),
      },
    };
    const first = await loadBusinessAccessState(cache, prisma as never, 'b-1');
    expect(first.type).toBe('cafe');
    expect(first.orderQuota).toEqual({ limit: 300, validUntil: null });

    // The plan changes; until billing invalidates, the cached entry answers.
    free = plan(500);
    const cached = await loadBusinessAccessState(cache, prisma as never, 'b-1');
    expect(cached.orderQuota?.limit).toBe(300);
    await invalidateBusinessBilling(cache, prisma as never, 'b-1');
    const fresh = await loadBusinessAccessState(cache, prisma as never, 'b-1');
    expect(fresh.orderQuota?.limit).toBe(500);
  });

  it('loadCachedMembership caches grants, not refusals', async () => {
    const { store, cache } = makeCache();
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
      businessUser: { findFirst: jest.fn().mockResolvedValue(null) },
      restaurant: { findUnique: jest.fn().mockResolvedValue(null) },
      franchise: { findUnique: jest.fn() },
      franchiseUser: { findFirst: jest.fn() },
    };

    await expect(
      loadCachedMembership(cache, prisma as never, 'u-1', 'b-1'),
    ).resolves.toBeNull();
    expect(store.size).toBe(0);
  });
});

describe('missing business (L2)', () => {
  it('reports a missing restaurant as deleted and does not cache it', async () => {
    const { store, cache } = makeCache();
    const prisma = {
      restaurant: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    const state = await loadBusinessAccessState(cache, prisma as never, 'b-x');

    expect(state.status).toBe('deleted');
    expect(store.size).toBe(0);
  });

  it('a member row for a missing restaurant grants nothing', async () => {
    const { cache } = makeCache();
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
      businessUser: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'bu', role: 'manager', permissions: [] }),
      },
      restaurant: { findUnique: jest.fn().mockResolvedValue(null) },
      franchise: { findUnique: jest.fn() },
      franchiseUser: { findFirst: jest.fn() },
    };

    await expect(
      loadCachedMembership(cache, prisma as never, 'u-1', 'b-x'),
    ).resolves.toBeNull();
  });
});

describe('assertBusinessPubliclyUsable (M4 helper)', () => {
  it('404s deleted or missing, 403s suspended, passes active', () => {
    expect(() => assertBusinessPubliclyUsable('deleted')).toThrow(
      NotFoundException,
    );
    expect(() => assertBusinessPubliclyUsable(undefined)).toThrow(
      NotFoundException,
    );
    expect(() => assertBusinessPubliclyUsable('suspended')).toThrow(
      ForbiddenException,
    );
    expect(() => assertBusinessPubliclyUsable('active')).not.toThrow();
  });
});

describe('invalidateOwnerBusinesses (M5)', () => {
  it('bumps biz-ctx and drops the plan cache for every owned business', async () => {
    const { store, cache } = makeCache();
    store.set(accessCacheKeys.planFeature('api', 'b-1'), true);
    const prisma = {
      restaurant: {
        findMany: jest.fn().mockResolvedValue([{ id: 'b-1', slug: 'acme' }]),
      },
    };

    await invalidateOwnerBusinesses(cache, prisma, 'u-owner');

    expect(prisma.restaurant.findMany).toHaveBeenCalledWith({
      where: { ownerId: 'u-owner' },
      select: { id: true, slug: true },
    });
    expect(store.has(accessCacheKeys.planFeature('api', 'b-1'))).toBe(false);
    expect(store.get(accessCacheKeys.contextVersion('acme'))).toBe(1);
  });
});
