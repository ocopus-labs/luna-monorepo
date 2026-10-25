import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { BusinessAccessGuard } from './business-access.guard';
import {
  accessCacheKeys,
  invalidateBusinessAccess,
  invalidateMemberAccess,
} from '../utils/access-cache.util';
import {
  ALLOW_CLOSING_BUSINESS_KEY,
  ALLOW_INACTIVE_BUSINESS_KEY,
} from '../decorators/allow-inactive-business.decorator';
import { BUSINESS_ROLES_KEY } from '../decorators/business-roles.decorator';
import { PERMISSION_KEY } from '../decorators/require-permission.decorator';
import { NOT_BUSINESS_SCOPED_KEY } from '../decorators/not-business-scoped.decorator';

/**
 * Tenant-isolation guard — the load-bearing authorization path for every
 * business-scoped endpoint, and the only thing that lets a franchise owner
 * reach locations they have no BusinessUser row for.
 *
 * These tests pin the two things that must never regress: a user with neither
 * a business membership nor a franchise membership is refused, and franchise
 * membership grants access *only* to businesses inside that same franchise.
 */

type Membership = { id: string; role: string; permissions: string[] } | null;

/**
 * The shape the guard actually reads off a request, and writes back to.
 *
 * Typed rather than `any` so the assertions below are checked: with `any` every
 * `request.businessUser` read was both unverified by the compiler and a lint
 * error, and a typo in a property name would have passed silently.
 */
interface GuardRequest {
  params: Record<string, unknown>;
  user?: { id: string };
  businessUser?: {
    id?: string;
    role: string;
    permissions: string[];
    franchiseAccess?: boolean;
    business?: unknown;
  };
}

const makeGuard = (opts: {
  businessUser?: Membership;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
  requiredRoles?: string[];
  requiredPermissions?: string[];
  cached?: unknown;
  /** `@AllowAnonymous` / `@OptionalAuth` on the route. */
  isPublic?: boolean;
  /** `@NotBusinessScoped` on the route. */
  notBusinessScoped?: boolean;
}) => {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ banned: false }),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    businessUser: {
      findFirst: jest.fn().mockResolvedValue(opts.businessUser ?? null),
    },
    // resolveEntitlement: no subscription row → Free.
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    business: {
      findUnique: jest.fn().mockResolvedValue({
        franchiseId: opts.franchiseIdOfBusiness ?? null,
        enabledFeatures: [],
        featureGraceExpiresAt: null,
      }),
    },
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(opts.franchiseUser ?? null),
    },
  };
  const cacheManager = {
    get: jest.fn().mockResolvedValue(opts.cached ?? undefined),
    set: jest.fn().mockResolvedValue(undefined),
  };
  // Key-aware: the guard asks this for four different things, and the
  // public-route check must not be answered with the role list.
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === 'PUBLIC' || key === 'OPTIONAL'
        ? opts.isPublic
        : key === NOT_BUSINESS_SCOPED_KEY
          ? opts.notBusinessScoped
          : key === PERMISSION_KEY
            ? opts.requiredPermissions
            : key === BUSINESS_ROLES_KEY
              ? opts.requiredRoles
              : undefined,
    ),
  };

  const guard = new BusinessAccessGuard(
    reflector as any,
    prisma as any,
    cacheManager as any,
  );

  const request: GuardRequest = {
    params: { businessId: 'b-1' },
    user: { id: 'u-1' },
  };
  // One cast, here, instead of `any` leaking into every call site: the guard
  // only ever touches `switchToHttp`, `getHandler` and `getClass`.
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;

  return { guard, context, request, prisma, cacheManager };
};

describe('BusinessAccessGuard — non-business-scoped requests', () => {
  it('passes through when there is no businessId param', async () => {
    const { guard, context, request } = makeGuard({});
    request.params = {};

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});

/**
 * FND-2: `DELETE /users/me/consents/assistant/:businessId` carries a business
 * id only as a value (the handler scopes to the session user), so someone who
 * has left the business can still withdraw.
 */
describe('BusinessAccessGuard — @NotBusinessScoped', () => {
  it('passes without resolving a membership', async () => {
    const { guard, context, request, prisma } = makeGuard({
      notBusinessScoped: true,
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
    expect(request.businessUser).toBeUndefined();
  });

  it('without it, a non-member is still refused', async () => {
    const { guard, context } = makeGuard({});
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

/**
 * No user on a business-scoped route.
 *
 * This used to `return true` unconditionally, on the theory that the auth guard
 * would deal with it. It does — but only if it has already run, and it had not:
 * Nest registers a module's own `APP_GUARD`s before those of the modules it
 * imports, so Better Auth's guard (contributed by the imported `AuthModule`)
 * ran *after* this one. Every request therefore looked anonymous here, took the
 * early return, and skipped the membership lookup, the role check and the
 * feature check — failing open on the tenant boundary. `AppModule` now
 * registers the auth guard itself so the order is explicit; these tests make
 * the guard fail closed regardless, so a future reordering is a 401 rather than
 * a silent bypass.
 */
describe('BusinessAccessGuard — unauthenticated', () => {
  it('refuses when the route is not public', async () => {
    const { guard, context, request } = makeGuard({});
    request.user = undefined;

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('does not resolve or attach a membership when it refuses', async () => {
    const { guard, context, request, prisma } = makeGuard({
      businessUser: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    request.user = undefined;

    await expect(guard.canActivate(context)).rejects.toThrow();
    expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
    expect(request.businessUser).toBeUndefined();
  });

  it('carries a machine-readable code', async () => {
    const { guard, context, request } = makeGuard({});
    request.user = undefined;

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'UNAUTHENTICATED' },
    });
  });

  it('still passes through on a genuinely public route', async () => {
    // Storefront menus and order-tracking pages are reached with no session at
    // all; there is no membership to resolve and nothing to check.
    const { guard, context, request } = makeGuard({ isPublic: true });
    request.user = undefined;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toBeUndefined();
  });
});

/**
 * A blank `businessId` is a business-scoped route with no business named — not
 * an unscoped route.
 *
 * The pass-through above used to be `if (!businessId)`, which an empty string
 * satisfies. So a request to `/business//agent/...` skipped the membership
 * lookup entirely and ran the handler with `request.businessUser` unset,
 * breaking the contract `@CurrentBusinessUser` documents and surfacing as
 * `TypeError: Cannot read properties of undefined (reading 'role')`.
 *
 * The 500 was the symptom worth noticing; the defect worth fixing is that the
 * tenant check was *skipped* rather than failed.
 */
describe('BusinessAccessGuard — blank businessId', () => {
  const blanks: [string, unknown][] = [
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['a non-string', 42],
  ];

  it.each(blanks)('refuses %s', async (_label, value) => {
    const { guard, context, request } = makeGuard({});
    request.params = { businessId: value };

    await expect(guard.canActivate(context)).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each(blanks)(
    'never lets %s reach the handler unscoped',
    async (_label, value) => {
      const { guard, context, request, prisma } = makeGuard({
        businessUser: { id: 'bu-1', role: 'manager', permissions: [] },
      });
      request.params = { businessId: value };

      await expect(guard.canActivate(context)).rejects.toThrow();

      // The two things that made the old behaviour dangerous rather than merely
      // noisy: no membership was resolved, and nothing was attached for the
      // handler to read.
      expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
      expect(request.businessUser).toBeUndefined();
    },
  );

  it('carries a machine-readable code', async () => {
    const { guard, context, request } = makeGuard({});
    request.params = { businessId: '' };

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      response: { code: 'INVALID_BUSINESS_ID' },
    });
  });

  it('still passes through when the param is genuinely absent', async () => {
    // The distinction the fix turns on: absent means "not a business-scoped
    // route", and those must keep working.
    const { guard, context, request } = makeGuard({});
    request.params = {};

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toBeUndefined();
  });

  it('still resolves a normal businessId', async () => {
    const { guard, context, request } = makeGuard({
      businessUser: {
        id: 'bu-1',
        role: 'manager',
        permissions: ['orders.read'],
      },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toEqual(
      expect.objectContaining({ role: 'manager' }),
    );
  });
});

describe('BusinessAccessGuard — direct business membership', () => {
  it('grants access and attaches the role', async () => {
    const { guard, context, request } = makeGuard({
      businessUser: {
        id: 'bu-1',
        role: 'manager',
        permissions: ['orders.read'],
      },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toEqual(
      expect.objectContaining({ role: 'manager' }),
    );
    // No franchise fallback should be consulted when a direct row exists.
    expect(request.businessUser.franchiseAccess).toBeUndefined();
  });

  it('attaches the membership id', async () => {
    // `Shift.businessUserId`, `LeaveRequest.businessUserId` and
    // `Appointment.staffId` all reference this row. Omitting it from the select
    // is what made every `req.businessUser.id` read `undefined` — a permanent
    // 400 on filing leave, and a dropped filter on reading it.
    const { guard, context, request } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser?.id).toBe('bu-1');
  });

  it('asks the database for the membership id', async () => {
    const { guard, context, prisma } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await guard.canActivate(context);
    const [{ select }] = (
      prisma.businessUser.findFirst.mock.calls as unknown[][]
    )[0] as [{ select: Record<string, boolean> }];
    expect(select.id).toBe(true);
  });

  it('caches under a key that a pre-id entry cannot answer', async () => {
    // The cached object gained a field. Without a new key, entries written
    // before the change keep being served for the whole 5-minute TTL — with
    // `id` undefined, which is the exact state being fixed.
    const { guard, context, cacheManager } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await guard.canActivate(context);
    const [key] = (cacheManager.get.mock.calls as unknown[][])[0] as [string];
    // v3 since the franchise-mapping / banned-user semantics changed (L1);
    // v4 since business VIEWER was removed.
    expect(key).toContain('v5');
  });
});

describe('BusinessAccessGuard — franchise fallback', () => {
  it('grants a franchise member access to a business in their franchise', async () => {
    const { guard, context, request } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: ['orders.read'] },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toEqual(
      expect.objectContaining({
        role: 'franchise_owner',
        franchiseAccess: true,
      }),
    );
  });

  it('scopes the franchise lookup to the business’s own franchise', async () => {
    const { guard, context, prisma } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: [] },
    });

    await guard.canActivate(context);

    // Membership in *some other* franchise must not satisfy this check.
    expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u-1', franchiseId: 'f-1', status: 'active' },
      }),
    );
  });

  it('refuses a user with no membership in the business’s franchise', async () => {
    const { guard, context } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: null,
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('refuses when the business belongs to no franchise', async () => {
    const { guard, context, prisma } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: null,
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    // Standalone business — there is no franchise to fall back to.
    expect(prisma.franchiseUser.findFirst).not.toHaveBeenCalled();
  });
});

describe('BusinessAccessGuard — @BusinessRoles enforcement', () => {
  it('rejects a role outside the required set', async () => {
    const { guard, context } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
      requiredRoles: ['business_owner', 'manager'],
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('applies the same role check to franchise-derived access', async () => {
    const { guard, context } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: [] },
      requiredRoles: ['super_admin'],
    });

    // A franchise owner must not slip past a role gate just because access
    // came in through the franchise path.
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

/* -------------------------------------------------------------------------- *
 * IDT-10 / IDT-03 / IDT-13 — invalidation, status, franchise mapping
 * -------------------------------------------------------------------------- */

/**
 * A guard over a real Map-backed cache and a mutable "database", so a
 * membership change followed by the shared invalidation helper can be observed
 * end to end: request (fills cache) -> change -> request.
 */
const makeLiveGuard = (opts: {
  membership: Membership;
  status?: string;
  allowInactive?: boolean;
  allowClosing?: boolean;
  closingPurgeAfter?: Date | null;
  piiErasedAt?: Date | null;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
  inactiveDirectRow?: boolean;
  banned?: boolean;
  franchiseStatus?: string;
}) => {
  const db = {
    membership: opts.membership,
    status: opts.status ?? 'active',
    inactiveDirectRow: opts.inactiveDirectRow ?? false,
    banned: opts.banned ?? false,
    franchiseStatus: opts.franchiseStatus ?? 'active',
  };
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
    user: {
      findUnique: jest.fn(() => Promise.resolve({ banned: db.banned })),
    },
    franchise: {
      findUnique: jest.fn(() =>
        Promise.resolve({ status: db.franchiseStatus }),
      ),
    },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { status: unknown } }) =>
        Promise.resolve(
          where.status === 'active'
            ? db.membership
            : db.inactiveDirectRow
              ? { id: 'bu-suspended' }
              : null,
        ),
      ),
      findMany: jest.fn(() =>
        Promise.resolve(db.membership ? [{ userId: 'u-1' }] : []),
      ),
    },
    // resolveEntitlement: no subscription row → Free.
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    business: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          slug: 'acme',
          franchiseId: opts.franchiseIdOfBusiness ?? null,
          enabledFeatures: ['pos'],
          featureGraceExpiresAt: null,
          status: db.status,
          closingPurgeAfter: opts.closingPurgeAfter ?? null,
          piiErasedAt: opts.piiErasedAt ?? null,
        }),
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(opts.franchiseUser ?? null),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === ALLOW_INACTIVE_BUSINESS_KEY
        ? opts.allowInactive
        : key === ALLOW_CLOSING_BUSINESS_KEY
          ? opts.allowClosing
          : undefined,
    ),
  };
  const guard = new BusinessAccessGuard(
    reflector as any,
    prisma as any,
    cacheManager as any,
  );
  const run = async (): Promise<GuardRequest> => {
    const request: GuardRequest = {
      params: { businessId: 'b-1' },
      user: { id: 'u-1' },
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext;
    await guard.canActivate(context);
    return request;
  };
  return { db, store, cacheManager, prisma, run };
};

describe('BusinessAccessGuard — membership cache invalidation (IDT-10)', () => {
  it('without invalidation a removed member is still served from cache', async () => {
    // Documents why the helper exists: the cache alone keeps answering.
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await live.run();
    live.db.membership = null;

    await expect(live.run()).resolves.toBeDefined();
  });

  it('refuses a removed member on the very next request once invalidated', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await live.run();
    expect(live.store.has(accessCacheKeys.membership('u-1', 'b-1'))).toBe(true);

    live.db.membership = null;
    await invalidateMemberAccess(
      live.cacheManager as never,
      live.prisma as never,
      'u-1',
      'b-1',
    );

    await expect(live.run()).rejects.toThrow(ForbiddenException);
  });

  it('applies a demotion on the next request once invalidated', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await live.run();

    live.db.membership = { id: 'bu-1', role: 'staff', permissions: [] };
    await invalidateMemberAccess(
      live.cacheManager as never,
      live.prisma as never,
      'u-1',
      'b-1',
    );

    const request = await live.run();
    expect(request.businessUser?.role).toBe('staff');
  });
});

describe('BusinessAccessGuard — business status (IDT-03)', () => {
  it.each([
    ['suspended', 'BUSINESS_SUSPENDED'],
    ['deleted', 'BUSINESS_DELETED'],
  ])('refuses a %s business with %s', async (status, code) => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'restaurant_owner', permissions: [] },
      status,
    });

    await expect(live.run()).rejects.toMatchObject({ response: { code } });
  });

  it('lets an @AllowInactiveBusiness route through', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'restaurant_owner', permissions: [] },
      status: 'suspended',
      allowInactive: true,
    });

    await expect(live.run()).resolves.toBeDefined();
  });

  describe('a closing business (compliance PR-3)', () => {
    const owner = { id: 'bu-1', role: 'restaurant_owner', permissions: [] };
    const future = () => new Date(Date.now() + 86_400_000);

    it('lets an @AllowClosingBusiness route (exports, restore) through inside the closing period', async () => {
      const live = makeLiveGuard({
        membership: owner,
        status: 'deleted',
        closingPurgeAfter: future(),
        allowClosing: true,
      });
      await expect(live.run()).resolves.toBeDefined();
    });

    it('refuses every other route of a closing business', async () => {
      const live = makeLiveGuard({
        membership: owner,
        status: 'deleted',
        closingPurgeAfter: future(),
      });
      await expect(live.run()).rejects.toMatchObject({
        response: { code: 'BUSINESS_DELETED' },
      });
    });

    it.each([
      [
        'past its closing period',
        { closingPurgeAfter: new Date(Date.now() - 1000) },
      ],
      [
        'already offboarded',
        {
          closingPurgeAfter: new Date(Date.now() + 86_400_000),
          piiErasedAt: new Date(),
        },
      ],
      ['deleted before PR-3 (no closing date)', { closingPurgeAfter: null }],
    ])('refuses the export routes of a business %s', async (_label, extra) => {
      const live = makeLiveGuard({
        membership: owner,
        status: 'deleted',
        allowClosing: true,
        ...extra,
      });
      await expect(live.run()).rejects.toMatchObject({
        response: { code: 'BUSINESS_DELETED' },
      });
    });

    it('does not open the export routes of a suspended business', async () => {
      const live = makeLiveGuard({
        membership: owner,
        status: 'suspended',
        closingPurgeAfter: future(),
        allowClosing: true,
      });
      await expect(live.run()).rejects.toMatchObject({
        response: { code: 'BUSINESS_SUSPENDED' },
      });
    });
  });

  it.each(['active', 'inactive'])('allows an %s business', async (status) => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      status,
    });
    await expect(live.run()).resolves.toBeDefined();
  });

  it('reads status from the cached features entry, with no extra query', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await live.run();
    const afterFirst = live.prisma.business.findUnique.mock.calls.length;
    await live.run();

    // The second request is answered entirely from cache.
    expect(live.prisma.business.findUnique).toHaveBeenCalledTimes(afterFirst);
    expect(
      live.store.get(accessCacheKeys.businessFeatures('b-1')),
    ).toMatchObject({ status: 'active' });
  });

  it('enforces a suspension on the next request once invalidated', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
    });
    await live.run();

    live.db.status = 'suspended';
    await invalidateBusinessAccess(
      live.cacheManager as never,
      live.prisma as never,
      'b-1',
    );

    await expect(live.run()).rejects.toMatchObject({
      response: { code: 'BUSINESS_SUSPENDED' },
    });
  });

  it('re-reads a cached features entry written before status existed', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      status: 'suspended',
    });
    live.store.set(accessCacheKeys.businessFeatures('b-1'), {
      enabledFeatures: ['pos'],
      featureGraceExpiresAt: null,
    });

    await expect(live.run()).rejects.toMatchObject({
      response: { code: 'BUSINESS_SUSPENDED' },
    });
  });
});

describe('BusinessAccessGuard — franchise role mapping (IDT-13)', () => {
  // Business VIEWER was removed (2026-10-07): non-owner franchise roles no
  // longer resolve to any business role, so they get no location access.
  it.each(['manager', 'viewer', 'something_new'])(
    'gives franchise %s no location access',
    async (franchiseRole) => {
      const live = makeLiveGuard({
        membership: null,
        franchiseIdOfBusiness: 'f-1',
        franchiseUser: { role: franchiseRole, permissions: ['billing:refund'] },
      });

      await expect(live.run()).rejects.toThrow(ForbiddenException);
    },
  );

  it('keeps a franchise owner a franchise owner', async () => {
    const live = makeLiveGuard({
      membership: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: [] },
    });

    const request = await live.run();
    expect(request.businessUser?.role).toBe('franchise_owner');
  });

  it('a franchise manager fails a manager-only route', async () => {
    const { guard, context } = makeGuard({
      businessUser: null,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'manager', permissions: [] },
      requiredRoles: ['restaurant_owner', 'franchise_owner', 'manager'],
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('a suspended direct row does not lock out the franchise owner (H2)', async () => {
    const live = makeLiveGuard({
      membership: null,
      inactiveDirectRow: true,
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: [] },
    });

    const request = await live.run();
    expect(request.businessUser?.role).toBe('franchise_owner');
  });

  it('a franchise owner added as staff keeps owner rights (H2)', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'staff', permissions: [] },
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'franchise_owner', permissions: [] },
    });

    const request = await live.run();
    expect(request.businessUser).toMatchObject({
      id: 'bu-1',
      role: 'franchise_owner',
      franchiseAccess: true,
    });
  });

  it('a franchise viewer with a direct manager row keeps manager', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'manager', permissions: [] },
      franchiseIdOfBusiness: 'f-1',
      franchiseUser: { role: 'viewer', permissions: [] },
    });

    const request = await live.run();
    expect(request.businessUser?.role).toBe('manager');
  });

  it.each(['suspended', 'deleted'])(
    'a %s franchise grants nothing (M1)',
    async (franchiseStatus) => {
      const live = makeLiveGuard({
        membership: null,
        franchiseIdOfBusiness: 'f-1',
        franchiseUser: { role: 'franchise_owner', permissions: [] },
        franchiseStatus,
      });

      await expect(live.run()).rejects.toThrow(ForbiddenException);
    },
  );
});

describe('BusinessAccessGuard — banned users (L6)', () => {
  it('refuses a banned user even with an active membership', async () => {
    const live = makeLiveGuard({
      membership: { id: 'bu-1', role: 'restaurant_owner', permissions: [] },
      banned: true,
    });

    await expect(live.run()).rejects.toThrow(ForbiddenException);
    expect(live.store.size).toBe(0);
  });
});

describe('BusinessAccessGuard — @RequirePermission uses effective permissions (M3)', () => {
  it('refuses a permission the member had revoked', async () => {
    const { guard, context } = makeGuard({
      businessUser: {
        id: 'bu-1',
        role: 'manager',
        permissions: ['operations:read'],
      },
      requiredPermissions: ['operations:update'],
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      'You do not have the required permissions for this action',
    );
  });

  it('allows a permission the member still holds', async () => {
    const { guard, context } = makeGuard({
      businessUser: {
        id: 'bu-1',
        role: 'manager',
        permissions: ['operations:read', 'operations:update'],
      },
      requiredPermissions: ['operations:update'],
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('caches under the v4 key', async () => {
    const { guard, context, cacheManager } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
    });

    await guard.canActivate(context);
    const [key] = (cacheManager.get.mock.calls as unknown[][])[0] as [string];
    expect(key).toBe('biz-access:v5:u-1:b-1');
  });
});

describe('BusinessAccessGuard — machine-readable 403 codes (BE-32)', () => {
  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      return (err as ForbiddenException).getResponse();
    }
    throw new Error('expected a rejection');
  };

  it('no membership → BUSINESS_ACCESS_DENIED', async () => {
    const { guard, context } = makeGuard({ businessUser: null });
    expect(await codeOf(guard.canActivate(context))).toMatchObject({
      code: 'BUSINESS_ACCESS_DENIED',
    });
  });

  it('role outside @BusinessRoles → ROLE_REQUIRED with the allowed roles', async () => {
    const { guard, context } = makeGuard({
      businessUser: { id: 'bu-1', role: 'staff', permissions: [] },
      requiredRoles: ['restaurant_owner', 'manager'],
    });
    expect(await codeOf(guard.canActivate(context))).toMatchObject({
      code: 'ROLE_REQUIRED',
      details: { requiredRoles: ['restaurant_owner', 'manager'] },
    });
  });

  it('revoked permission → PERMISSION_REQUIRED naming only the missing one', async () => {
    const { guard, context } = makeGuard({
      businessUser: {
        id: 'bu-1',
        role: 'manager',
        permissions: ['operations:read'],
      },
      requiredPermissions: ['operations:read', 'operations:update'],
    });
    expect(await codeOf(guard.canActivate(context))).toMatchObject({
      code: 'PERMISSION_REQUIRED',
      details: { requiredPermissions: ['operations:update'] },
    });
  });
});
