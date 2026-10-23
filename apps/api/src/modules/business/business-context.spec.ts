/**
 * Same ESM stubs as business.service.spec.ts: the common barrel re-exports
 * `@thallesp/nestjs-better-auth` and the guards pull in `better-auth/node`.
 */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { ForbiddenException } from '@nestjs/common';
import { getRolePermissions } from 'src/lib/auth/roles.constants';
import {
  invalidateMembershipPairs,
  loadImpersonationState,
} from 'src/lib/common';
import { BusinessService } from './business.service';
import { BusinessController } from './business.controller';
import {
  ProductAnalyticsService,
  ProductFlagsService,
} from 'src/modules/product-analytics';

/**
 * The business list and context the web shell is built from (PRD 00 §3):
 * the caller's role per business (BE-34), effective permissions and
 * franchise access (BE-35), impersonation state (BE-08) and the codes on
 * the context route's 403 (BE-32).
 */

type Biz = {
  id: string;
  slug: string;
  status: string;
  franchiseId: string | null;
};

function makeWorld(opts: {
  direct: Array<{
    business: Biz;
    role: string;
    permissions?: string[];
    status?: string;
  }>;
  franchiseBusinesses?: Biz[];
  franchiseUser?: { franchiseId: string; role: string } | null;
  franchiseStatus?: string;
}) {
  const all = [
    ...opts.direct.map((d) => d.business),
    ...(opts.franchiseBusinesses ?? []),
  ];
  const directRows = opts.direct.map((d, i) => ({
    id: `bu-${i}`,
    userId: 'u-1',
    restaurantId: d.business.id,
    role: d.role,
    permissions: d.permissions ?? [],
    status: d.status ?? 'active',
    restaurant: d.business,
  }));

  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ banned: false }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    businessUser: {
      findMany: jest.fn(({ where }: { where: { status?: string } }) =>
        Promise.resolve(
          directRows.filter((r) => !where.status || r.status === where.status),
        ),
      ),
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: {
            userId?: string;
            restaurantId: string;
            status?: string | { not: string };
            role?: string;
          };
        }) => {
          if (!where.userId) return Promise.resolve(null); // owner lookup
          const row = directRows.find(
            (r) =>
              r.restaurantId === where.restaurantId &&
              (typeof where.status === 'string'
                ? r.status === where.status
                : where.status
                  ? r.status !== where.status.not
                  : true),
          );
          return Promise.resolve(row ?? null);
        },
      ),
    },
    restaurant: {
      findUnique: jest.fn(
        ({ where }: { where: { id?: string; slug?: string } }) =>
          Promise.resolve(
            all.find((b) => b.id === where.id || b.slug === where.slug) ?? null,
          ),
      ),
      findMany: jest.fn().mockResolvedValue(opts.franchiseBusinesses ?? []),
    },
    franchiseUser: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          opts.franchiseUser
            ? [{ franchiseId: opts.franchiseUser.franchiseId }]
            : [],
        ),
      findFirst: jest.fn().mockResolvedValue(
        opts.franchiseUser
          ? {
              ...opts.franchiseUser,
              permissions: [],
              status: 'active',
            }
          : null,
      ),
    },
    franchise: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ status: opts.franchiseStatus ?? 'active' }),
    },
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    impersonationSession: { findUnique: jest.fn().mockResolvedValue(null) },
  };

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
  };

  const service = new BusinessService(
    prisma as never,
    {} as never,
    {} as never,
    { create: jest.fn() } as never,
    cache as never,
  );
  const capabilities = { forUser: jest.fn() };
  const controller = new BusinessController(
    service,
    prisma as never,
    capabilities as never,
  );
  return { service, controller, prisma, cache, directRows, capabilities };
}

const biz = (id: string, franchiseId: string | null = null): Biz => ({
  id,
  slug: `${id}-slug`,
  status: 'active',
  franchiseId,
});

describe('GET /business — caller role per business (BE-34)', () => {
  it('returns the direct role and franchiseAccess=false', async () => {
    const { service } = makeWorld({
      direct: [
        { business: biz('a'), role: 'restaurant_owner' },
        { business: biz('b'), role: 'staff' },
      ],
    });

    const list = await service.getUserBusinesses('u-1');
    // settings.palette defaults to luna on every row.
    expect(
      list.map((b) => (b.settings as { palette: string }).palette),
    ).toEqual(['luna', 'luna']);
    expect(list.map((b) => [b.id, b.role, b.franchiseAccess])).toEqual([
      ['a', 'restaurant_owner', false],
      ['b', 'staff', false],
    ]);
  });

  it('marks franchise-only locations with the mapped role', async () => {
    const { service } = makeWorld({
      direct: [],
      franchiseBusinesses: [biz('loc-1', 'f-1')],
      franchiseUser: { franchiseId: 'f-1', role: 'franchise_owner' },
    });

    const [row] = await service.getUserBusinesses('u-1');
    expect(row).toMatchObject({
      id: 'loc-1',
      role: 'franchise_owner',
      franchiseAccess: true,
    });
  });

  it('a franchise owner listed as staff at a location shows as franchise owner', async () => {
    const { service } = makeWorld({
      direct: [{ business: biz('loc-1', 'f-1'), role: 'staff' }],
      franchiseUser: { franchiseId: 'f-1', role: 'franchise_owner' },
    });

    const [row] = await service.getUserBusinesses('u-1');
    expect(row.role).toBe('franchise_owner');
  });

  it('drops a location the guard would refuse (suspended franchise, no direct row)', async () => {
    const { service } = makeWorld({
      direct: [{ business: biz('own'), role: 'restaurant_owner' }],
      franchiseBusinesses: [biz('loc-1', 'f-1')],
      franchiseUser: { franchiseId: 'f-1', role: 'franchise_owner' },
      franchiseStatus: 'suspended',
    });

    const list = await service.getUserBusinesses('u-1');
    expect(list.map((b) => b.id)).toEqual(['own']);
  });

  it('caches under the v3 key (rows carry role)', async () => {
    const { service, cache } = makeWorld({
      direct: [{ business: biz('a'), role: 'manager' }],
    });
    await service.getUserBusinesses('u-1');
    expect(cache.set).toHaveBeenCalledWith(
      'user-businesses:v3:u-1',
      expect.any(Array),
      expect.any(Number),
    );
  });
});

describe('GET /business/slug/:slug/context — effective permissions (BE-35)', () => {
  it('returns role defaults minus revocations', async () => {
    const managerDefaults = getRolePermissions('manager');
    const kept = managerDefaults.filter((p) => p !== 'catalog:update');
    const { service } = makeWorld({
      direct: [{ business: biz('a'), role: 'manager', permissions: kept }],
    });

    const ctx = await service.getBusinessContext('u-1', 'a-slug');
    expect(ctx?.role).toBe('manager');
    expect(ctx?.effectivePermissions).not.toContain('catalog:update');
    expect(ctx?.effectivePermissions).toContain('catalog:read');
    expect(ctx?.franchiseAccess).toBe(false);
  });

  // Business VIEWER was removed (2026-10-07): a franchise viewer (or legacy
  // manager) has no location access without a direct membership.
  it.each(['viewer', 'manager'])(
    'a franchise %s gets no context for a location',
    async (role) => {
      const { service } = makeWorld({
        direct: [],
        franchiseBusinesses: [biz('loc-1', 'f-1')],
        franchiseUser: { franchiseId: 'f-1', role },
      });

      expect(await service.getBusinessContext('u-1', 'loc-1-slug')).toBeNull();
    },
  );

  it('does not list franchise-only locations for a franchise viewer', async () => {
    const { service } = makeWorld({
      direct: [{ business: biz('own'), role: 'staff' }],
      franchiseBusinesses: [biz('loc-1', 'f-1')],
      franchiseUser: { franchiseId: 'f-1', role: 'viewer' },
    });

    const list = await service.getUserBusinesses('u-1');
    expect(list.map((b) => b.id)).toEqual(['own']);
  });

  it('a demotion shows on the next context load, without a context-version bump', async () => {
    const { service, cache, directRows } = makeWorld({
      direct: [{ business: biz('a'), role: 'manager' }],
    });
    expect((await service.getBusinessContext('u-1', 'a-slug'))?.role).toBe(
      'manager',
    );

    // The row changes and only the guard's membership entry is dropped (the
    // narrowest invalidation): the context must follow the guard.
    directRows[0].role = 'staff';
    await invalidateMembershipPairs(cache as never, [
      { userId: 'u-1', businessId: 'a' },
    ]);

    expect((await service.getBusinessContext('u-1', 'a-slug'))?.role).toBe(
      'staff',
    );
  });

  it('returns null for an unknown slug and for a non-member', async () => {
    const { service } = makeWorld({
      direct: [{ business: biz('a'), role: 'manager', status: 'suspended' }],
    });
    expect(await service.getBusinessContext('u-1', 'nope')).toBeNull();
    expect(await service.getBusinessContext('u-1', 'a-slug')).toBeNull();
  });
});

describe('BusinessController.getContext — response and 403 codes', () => {
  const session = (role?: string) =>
    ({
      user: { id: 'u-1', email: 'x@y.z', role },
      session: { id: 'sess-1' },
    }) as never;

  it('returns the BE-35 fields and impersonation=null', async () => {
    const { controller } = makeWorld({
      direct: [{ business: biz('a'), role: 'restaurant_owner' }],
    });

    const res = await controller.getContext('a-slug', session(), {} as never);
    expect(res).toMatchObject({
      userRole: 'restaurant_owner',
      franchiseAccess: false,
      impersonation: null,
    });
    expect(res.business.settings.palette).toBe('luna');
    expect(res.effectivePermissions).toEqual(
      getRolePermissions('restaurant_owner'),
    );
  });

  it('gives the grant notice list (endingGrants) to owners only (pricing v3 P3)', async () => {
    const ending = [
      {
        slug: 'reviews',
        source: 'grandfather',
        expiresAt: new Date('2027-01-22T00:00:00Z'),
        createdAt: new Date('2026-10-24T00:00:00Z'),
      },
    ];
    for (const [role, expected] of [
      ['restaurant_owner', ending],
      ['manager', []],
      ['staff', []],
    ] as const) {
      const { controller, service } = makeWorld({
        direct: [{ business: biz('a'), role }],
      });
      const real = await service.getBusinessContext('u-1', 'a-slug');
      if (!real) throw new Error('no context');
      jest.spyOn(service, 'getBusinessContext').mockResolvedValue({
        ...real,
        billing: {
          ...real.billing,
          grants: ['reviews'],
          endingGrants: ending,
        },
      });
      const res = await controller.getContext('a-slug', session(), {} as never);
      expect(res.billing.endingGrants).toEqual(expected);
      expect(res.billing.grants).toEqual(['reviews']);
    }
  });

  describe('?include=capabilities (perf PR 5)', () => {
    const SET = {
      version: 'v1:abc',
      role: 'restaurant_owner',
      tier: 'FREE',
      grace: false,
      allowed: new Set(['pos.sell']),
      denied: { 'finance.view': 'plan' },
    };

    it('adds the set GET …/capabilities would give, for this business', async () => {
      const { controller, capabilities } = makeWorld({
        direct: [{ business: biz('a'), role: 'restaurant_owner' }],
      });
      capabilities.forUser.mockResolvedValue(SET);
      const res = await controller.getContext(
        'a-slug',
        session(),
        {} as never,
        'capabilities',
      );
      expect(capabilities.forUser).toHaveBeenCalledWith('u-1', 'a');
      expect(res.capabilities).toEqual({
        ...SET,
        allowed: ['pos.sell'],
        denied: { 'finance.view': 'plan' },
      });
    });

    it('is left out without the parameter', async () => {
      const { controller, capabilities } = makeWorld({
        direct: [{ business: biz('a'), role: 'restaurant_owner' }],
      });
      const res = await controller.getContext('a-slug', session(), {} as never);
      expect(res.capabilities).toBeUndefined();
      expect(capabilities.forUser).not.toHaveBeenCalled();
    });

    it('is left out for a shared device paired to another business', async () => {
      const { controller, capabilities } = makeWorld({
        direct: [{ business: biz('a'), role: 'restaurant_owner' }],
      });
      const req = { ocopusDevice: { kind: 'shared', restaurantId: 'b' } };
      const res = await controller.getContext(
        'a-slug',
        session(),
        req as never,
        'capabilities',
      );
      expect(res.capabilities).toBeUndefined();
      expect(capabilities.forUser).not.toHaveBeenCalled();
    });

    it('is left out when there is no membership to evaluate', async () => {
      const { controller, capabilities } = makeWorld({
        direct: [{ business: biz('a'), role: 'restaurant_owner' }],
      });
      capabilities.forUser.mockResolvedValue(null);
      const res = await controller.getContext(
        'a-slug',
        session(),
        {} as never,
        'capabilities',
      );
      expect(res.capabilities).toBeUndefined();
    });
  });

  it('reports impersonation from the server-side session row (BE-08)', async () => {
    const { controller, prisma } = makeWorld({
      direct: [{ business: biz('a'), role: 'restaurant_owner' }],
    });
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    prisma.impersonationSession.findUnique.mockResolvedValue({
      adminUserId: 'admin-1',
      targetUserId: 'u-1',
      expiresAt,
    });
    prisma.user.findMany.mockResolvedValue([
      { id: 'admin-1', name: 'Ada Admin' },
      { id: 'u-1', name: 'Owner One' },
    ]);

    const res = await controller.getContext('a-slug', session(), {} as never);
    expect(prisma.impersonationSession.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { impSessionId: 'sess-1' } }),
    );
    expect(res.impersonation).toEqual({
      active: true,
      adminId: 'admin-1',
      adminName: 'Ada Admin',
      targetUserId: 'u-1',
      targetName: 'Owner One',
      mode: 'read',
      expiresAt,
      expired: false,
    });
  });

  it('unknown slug and no membership share BUSINESS_ACCESS_DENIED', async () => {
    const { controller } = makeWorld({ direct: [] });
    for (const slug of ['nope', 'a-slug']) {
      await expect(
        controller.getContext(slug, session(), {} as never),
      ).rejects.toMatchObject({
        response: { code: 'BUSINESS_ACCESS_DENIED' },
      });
    }
  });

  it('a platform admin without membership gets ADMIN_IMPERSONATION_REQUIRED', async () => {
    const { controller } = makeWorld({ direct: [] });
    const err = await controller
      .getContext('nope', session('super_admin'), {} as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'ADMIN_IMPERSONATION_REQUIRED',
    });
  });
});

describe('loadImpersonationState', () => {
  it('reports an expired row as expired (the banner offers Stop), a stopped row as none', async () => {
    const expiresAt = new Date(Date.now() - 1000);
    const prisma = {
      impersonationSession: {
        findUnique: jest.fn().mockResolvedValue({
          adminUserId: 'a',
          targetUserId: 't',
          expiresAt,
          endedAt: null,
          mode: 'write',
        }),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    expect(await loadImpersonationState(prisma as never, 'sess')).toMatchObject(
      {
        active: true,
        mode: 'write',
        expired: true,
      },
    );
    prisma.impersonationSession.findUnique.mockResolvedValue({
      adminUserId: 'a',
      targetUserId: 't',
      expiresAt,
      endedAt: new Date(),
      mode: 'read',
    });
    prisma.user.findMany.mockClear();
    expect(await loadImpersonationState(prisma as never, 'sess')).toBeNull();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('returns null without a session id', async () => {
    const prisma = {
      impersonationSession: { findUnique: jest.fn() },
      user: { findMany: jest.fn() },
    };
    expect(await loadImpersonationState(prisma as never, undefined)).toBeNull();
    expect(prisma.impersonationSession.findUnique).not.toHaveBeenCalled();
  });
});

describe('BusinessController.getContext — product flags (PostHog plan §1.6)', () => {
  const session = {
    user: { id: 'u-1', email: 'x@y.z' },
    session: { id: 'sess-1' },
  } as never;
  const cafe = () => ({ ...biz('a'), type: 'cafe' }) as Biz;

  function withFlags(forUser: jest.Mock) {
    const world = makeWorld({
      direct: [{ business: cafe(), role: 'manager' }],
    });
    const controller = new BusinessController(
      world.service,
      world.prisma as never,
      world.capabilities as never,
      { forUser } as never,
    );
    return { ...world, controller };
  }

  const prismaCalls = (prisma: Record<string, Record<string, jest.Mock>>) =>
    Object.values(prisma).reduce(
      (n, model) =>
        n + Object.values(model).reduce((m, fn) => m + fn.mock.calls.length, 0),
      0,
    );

  it('adds the flags, from what the context already loaded (no extra read)', async () => {
    const forUser = jest.fn().mockResolvedValue({ replay_android: false });
    const { controller, prisma } = withFlags(forUser);
    const res = await controller.getContext('a-slug', session, {} as never);
    expect(res.flags).toEqual({ replay_android: false });
    expect(forUser).toHaveBeenCalledWith({
      userId: 'u-1',
      businessId: 'a',
      businessType: 'cafe',
      planTier: 'free',
      role: 'manager',
    });

    // The same request without the flags service reads exactly as much.
    const plain = makeWorld({
      direct: [{ business: cafe(), role: 'manager' }],
    });
    const without = await plain.controller.getContext(
      'a-slug',
      session,
      {} as never,
    );
    expect(without.flags).toBeUndefined();
    expect(prismaCalls(prisma as never)).toBe(
      prismaCalls(plain.prisma as never),
    );
  });

  it('gives the defaults with analytics off (the real services)', async () => {
    const flags = new ProductFlagsService(new ProductAnalyticsService());
    const world = makeWorld({
      direct: [{ business: biz('a'), role: 'restaurant_owner' }],
    });
    const controller = new BusinessController(
      world.service,
      world.prisma as never,
      world.capabilities as never,
      flags,
    );
    const res = await controller.getContext('a-slug', session, {} as never);
    expect(res.flags).toEqual({ replay_android: false });
  });
});
