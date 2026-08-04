import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { BusinessAccessGuard } from './business-access.guard';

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
    restaurant?: unknown;
  };
}

const makeGuard = (opts: {
  businessUser?: Membership;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
  requiredRoles?: string[];
  cached?: unknown;
  /** `@AllowAnonymous` / `@OptionalAuth` on the route. */
  isPublic?: boolean;
}) => {
  const prisma = {
    businessUser: {
      findFirst: jest.fn().mockResolvedValue(opts.businessUser ?? null),
    },
    restaurant: {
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
        : opts.requiredRoles,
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
    expect(key).toContain('v2');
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
    expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-1', franchiseId: 'f-1', status: 'active' },
    });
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
      businessUser: { id: 'bu-1', role: 'viewer', permissions: [] },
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
      franchiseUser: { role: 'viewer', permissions: [] },
      requiredRoles: ['business_owner', 'manager'],
    });

    // A franchise viewer must not slip past a role gate just because access
    // came in through the franchise path.
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });
});
