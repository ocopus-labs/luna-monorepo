import { ForbiddenException } from '@nestjs/common';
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

type Membership = { role: string; permissions: string[] } | null;

const makeGuard = (opts: {
  businessUser?: Membership;
  franchiseIdOfBusiness?: string | null;
  franchiseUser?: { role: string; permissions: string[] } | null;
  requiredRoles?: string[];
  cached?: unknown;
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
  const reflector = {
    getAllAndOverride: jest.fn().mockReturnValue(opts.requiredRoles),
  };

  const guard = new BusinessAccessGuard(
    reflector as any,
    prisma as any,
    cacheManager as any,
  );

  const request: any = {
    params: { businessId: 'b-1' },
    user: { id: 'u-1' },
  };
  const context: any = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => ({}),
    getClass: () => ({}),
  };

  return { guard, context, request, prisma, cacheManager };
};

describe('BusinessAccessGuard — non-business-scoped requests', () => {
  it('passes through when there is no businessId param', async () => {
    const { guard, context, request } = makeGuard({});
    request.params = {};

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('defers to the auth guard when unauthenticated', async () => {
    const { guard, context, request } = makeGuard({});
    request.user = undefined;

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});

describe('BusinessAccessGuard — direct business membership', () => {
  it('grants access and attaches the role', async () => {
    const { guard, context, request } = makeGuard({
      businessUser: { role: 'manager', permissions: ['orders.read'] },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.businessUser).toEqual(
      expect.objectContaining({ role: 'manager' }),
    );
    // No franchise fallback should be consulted when a direct row exists.
    expect(request.businessUser.franchiseAccess).toBeUndefined();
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
      businessUser: { role: 'viewer', permissions: [] },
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
