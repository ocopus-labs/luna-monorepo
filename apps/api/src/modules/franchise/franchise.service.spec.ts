/**
 * `franchise.service.ts` now imports the `src/modules/business` barrel (to
 * delegate location creation to BusinessService), which reaches
 * `business.controller` -> `src/lib/common` -> `@thallesp/nestjs-better-auth`,
 * an ESM-only package using `import.meta` that ts-jest cannot downlevel to
 * CJS. Same stub as `business.service.spec.ts`; the decorators are
 * metadata-only and unreachable from the paths under test.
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

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FranchiseService } from './franchise.service';

/**
 * Franchise authorization.
 *
 * These endpoints were reachable cross-tenant by any authenticated user who
 * knew a franchise UUID — they took no userId and never checked membership.
 * These tests pin the fix: every franchise-id-scoped method must reject a
 * non-member, reads are open to any active member, and mutations are
 * owner-only. `pushMenuToLocations` gets extra coverage because it is a
 * destructive cross-location write.
 */

type Role = 'franchise_owner' | 'manager' | 'viewer';

/** `tx.user.updateMany` in franchise creation (cancels a pending deletion). */
const userUpdateMany = jest.fn().mockResolvedValue({ count: 0 });

/** `membership` = the FranchiseUser row findFirst resolves to, or null. */
const makeService = (membership: { role: Role } | null) => {
  const prisma = {
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(membership),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'f-1',
        status: 'active',
        name: 'Acme',
        menuTemplate: { categories: ['mains'] },
      }),
    },
    restaurant: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'b-1', name: 'Location 1' }]),
      // Present so the delegation tests can assert it is never called --
      // location rows must be written by BusinessService, not here.
      create: jest.fn(),
    },
    order: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    menuItem: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  // Interactive form runs the callback on the same client (the menu sync).
  prisma.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === 'function'
      ? (arg as (tx: unknown) => unknown)(prisma)
      : Promise.resolve([]),
  );
  // Location creation delegates to BusinessService; these tests exercise
  // franchise authz, not business creation, so a stub is enough.
  const businessService = { create: jest.fn() };
  // Plan gate on franchise creation. Defaults to an eligible plan so the
  // membership tests below aren't all short-circuited by billing.
  const subscriptionService = {
    checkMultiLocationAccess: jest.fn().mockResolvedValue({ allowed: true }),
  };
  // Franchise logos go through Cloudinary; these tests pass URLs (not `data:`
  // URIs), so the upload is never reached -- the stub just satisfies the ctor.
  const cloudinaryService = {
    uploadImage: jest
      .fn()
      .mockResolvedValue({ url: 'https://cdn.test/logo.png', publicId: 'p-1' }),
  };
  const eventEmitter = { emit: jest.fn() };
  const service = new FranchiseService(
    prisma as any,
    businessService as any,
    subscriptionService as any,
    cloudinaryService as any,
    undefined,
    eventEmitter as any,
  );
  return {
    service,
    eventEmitter,
    prisma,
    businessService,
    subscriptionService,
    cloudinaryService,
  };
};

/** Every method that takes a franchise id and previously had no authz. */
const readMethods: [string, (s: FranchiseService) => Promise<unknown>][] = [
  ['getBusinesses', (s) => s.getBusinesses('f-1', 'u-outsider')],
  ['getStaff', (s) => s.getStaff('f-1', 'u-outsider')],
  [
    'getAggregatedAnalytics',
    (s) => s.getAggregatedAnalytics('f-1', 'u-outsider'),
  ],
  [
    'getLocationComparison',
    (s) => s.getLocationComparison('f-1', 'u-outsider'),
  ],
  ['getAuditTrail', (s) => s.getAuditTrail('f-1', 'u-outsider')],
];

describe('FranchiseService — cross-tenant reads', () => {
  it.each(readMethods)('%s rejects a non-member', async (_name, call) => {
    const { service } = makeService(null);
    await expect(call(service)).rejects.toThrow(ForbiddenException);
  });

  it.each(readMethods)('%s allows a franchise viewer', async (_name, call) => {
    const { service } = makeService({ role: 'viewer' });
    await expect(call(service)).resolves.toBeDefined();
  });

  it('does not query business data when access is denied', async () => {
    const { service, prisma } = makeService(null);

    await expect(service.getStaff('f-1', 'u-outsider')).rejects.toThrow(
      ForbiddenException,
    );

    // The authz check must short-circuit before any data read — otherwise a
    // timing difference still discloses whether the franchise exists.
    expect(prisma.franchiseUser.findMany).not.toHaveBeenCalled();
  });
});

describe('FranchiseService.pushMenuToLocations', () => {
  it('rejects a non-member', async () => {
    const { service, prisma } = makeService(null);

    await expect(
      service.pushMenuToLocations('f-1', 'u-outsider'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.menuItem.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['manager', 'viewer'] as const)(
    'rejects a franchise %s — menu sync is owner-only',
    async (role) => {
      const { service, prisma } = makeService({ role });

      await expect(
        service.pushMenuToLocations('f-1', 'u-staff'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('allows the franchise owner', async () => {
    const { service } = makeService({ role: 'franchise_owner' });

    await expect(
      service.pushMenuToLocations('f-1', 'u-owner'),
    ).resolves.toEqual(expect.objectContaining({ synced: 1 }));
  });

  it('re-scopes caller-supplied locationIds by franchiseId', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });

    // A caller passing a business belonging to someone else's franchise must
    // not be able to reach it — the franchiseId filter has to survive.
    await service.pushMenuToLocations('f-1', 'u-owner', ['b-1', 'b-other']);

    expect(prisma.restaurant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          franchiseId: 'f-1',
          id: { in: ['b-1', 'b-other'] },
        }),
      }),
    );
  });

  it('writes every location in one transaction', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });
    prisma.restaurant.findMany.mockResolvedValue([
      { id: 'b-1' },
      { id: 'b-2' },
    ]);

    await service.pushMenuToLocations('f-1', 'u-owner');

    // A mid-sync failure must not leave the franchise half-updated.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.menuItem.updateMany).toHaveBeenCalledTimes(2);
  });

  it('bumps each location menu revision and signals catalog:changed (BE-READ-02)', async () => {
    const { service, prisma, eventEmitter } = makeService({
      role: 'franchise_owner',
    });
    prisma.restaurant.findMany.mockResolvedValue([{ id: 'b-1' }]);
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm-1', restaurantId: 'b-1', revision: 12 },
    ]);

    await service.pushMenuToLocations('f-1', 'u-owner');

    expect(prisma.menuItem.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'b-1' },
        data: expect.objectContaining({ revision: { increment: 1 } }),
      }),
    );
    expect(prisma.menuItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'b-1' } }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'catalog.changed',
      expect.objectContaining({
        businessId: 'b-1',
        revision: 12,
        scopes: ['items', 'categories', 'modifiers', 'layout'],
      }),
    );
  });

  it('records the feed row and the price book row inside the sync transaction (OFF-02a)', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });
    prisma.restaurant.findMany.mockResolvedValue([{ id: 'b-1' }]);
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'm-1', restaurantId: 'b-1', revision: 12 },
    ]);
    let inTx = false;
    prisma.$transaction.mockImplementation(async (cb: any) => {
      inTx = true;
      try {
        return await cb(prisma);
      } finally {
        inTx = false;
      }
    });
    const seen: boolean[] = [];
    prisma.$executeRaw.mockImplementation(() => {
      seen.push(inTx);
      return Promise.resolve(1);
    });

    await service.pushMenuToLocations('f-1', 'u-owner');

    const sql = prisma.$executeRaw.mock.calls.map((c: any[]) =>
      (c[0] as string[]).join('?'),
    );
    expect(sql.some((q: string) => q.includes('"change_log"'))).toBe(true);
    expect(sql.some((q: string) => q.includes('"menu_revisions"'))).toBe(true);
    expect(seen).toEqual([true, true]);
    // Tenant: both rows carry the location's own id.
    for (const call of prisma.$executeRaw.mock.calls) {
      expect(call).toContain('b-1');
    }
  });
});

describe('FranchiseService.validateFranchiseAccess', () => {
  it('rejects a membership whose role is not allowed', async () => {
    const { service } = makeService({ role: 'viewer' });

    await expect(
      service.validateFranchiseAccess('u-1', 'f-1', ['franchise_owner']),
    ).rejects.toThrow(ForbiddenException);
  });

  it('only counts active memberships', async () => {
    const { service, prisma } = makeService({ role: 'franchise_owner' });

    await service.validateFranchiseAccess('u-1', 'f-1', ['franchise_owner']);

    expect(prisma.franchiseUser.findFirst).toHaveBeenCalledWith({
      where: { userId: 'u-1', franchiseId: 'f-1', status: 'active' },
    });
  });
});

/**
 * Location creation under a franchise.
 *
 * This path used to write the Restaurant row itself, skipping the
 * location-limit check, feature defaults, audit log, expense seeding and
 * currency/timezone mirroring that `BusinessService.create` performs. It now
 * delegates, and passes the franchise context so the link happens inside that
 * service's transaction rather than as a follow-up update that could fail and
 * orphan the business.
 */
describe('FranchiseService.createBusiness', () => {
  const DTO = {
    name: 'Acme Pune',
    type: 'restaurant',
    address: { street: '1 Main St', city: 'Pune', country: 'IN' },
    contact: { email: 'pune@acme.test', phone: '9999999999' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR', taxRate: '5' },
  } as never;

  it('rejects a non-member', async () => {
    const { service, businessService } = makeService(null);

    await expect(
      service.createBusiness('f-1', DTO, 'u-outsider'),
    ).rejects.toThrow(ForbiddenException);
    expect(businessService.create).not.toHaveBeenCalled();
  });

  it.each(['manager', 'viewer'] as const)(
    'rejects a franchise %s — adding locations is owner-only',
    async (role) => {
      const { service, businessService } = makeService({ role });

      await expect(
        service.createBusiness('f-1', DTO, 'u-staff'),
      ).rejects.toThrow(ForbiddenException);
      expect(businessService.create).not.toHaveBeenCalled();
    },
  );

  it('delegates to BusinessService with the franchise context attached', async () => {
    const { service, businessService } = makeService({
      role: 'franchise_owner',
    });
    businessService.create.mockResolvedValue({ id: 'biz-9' });

    await service.createBusiness('f-1', DTO, 'u-owner');

    expect(businessService.create).toHaveBeenCalledWith(DTO, 'u-owner', {
      franchiseId: 'f-1',
      configSource: 'hybrid',
    });
  });

  it('does not write the restaurant row itself', async () => {
    const { service, prisma, businessService } = makeService({
      role: 'franchise_owner',
    });
    businessService.create.mockResolvedValue({ id: 'biz-9' });

    await service.createBusiness('f-1', DTO, 'u-owner');

    // The single create path is BusinessService's -- a second one here is how
    // the two diverged in the first place.
    expect(prisma.restaurant.create).not.toHaveBeenCalled();
  });
});

/**
 * Franchise creation was completely unguarded -- no role check, no plan check.
 * Any authenticated session could create unlimited franchises on a free plan.
 * Eligibility is the plan's multi-location allowance, since a franchise is
 * inherently multi-location.
 */
describe('FranchiseService.create — plan gate', () => {
  const DTO = { name: 'Acme Group' } as never;

  it('rejects a single-location plan', async () => {
    const { service, prisma, subscriptionService } = makeService(null);
    subscriptionService.checkMultiLocationAccess.mockResolvedValue({
      allowed: false,
      limit: 1,
      message: 'Your Free plan covers a single location.',
    });

    await expect(service.create(DTO, 'u-free')).rejects.toThrow(
      ForbiddenException,
    );
    // Nothing may be written before the gate passes.
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('surfaces the upgrade message from the subscription check', async () => {
    const { service, subscriptionService } = makeService(null);
    subscriptionService.checkMultiLocationAccess.mockResolvedValue({
      allowed: false,
      message: 'Your Free plan covers a single location.',
    });

    await expect(service.create(DTO, 'u-free')).rejects.toThrow(
      'Your Free plan covers a single location.',
    );
  });

  it('allows a multi-location plan', async () => {
    const { service, prisma, subscriptionService } = makeService(null);
    subscriptionService.checkMultiLocationAccess.mockResolvedValue({
      allowed: true,
      limit: 5,
    });
    // generateSlug() probes this until it finds a free slug. The shared mock
    // always resolves an existing franchise, which would spin forever.
    prisma.franchise.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation(
      async (cb: (tx: unknown) => unknown) =>
        cb({
          franchise: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'f-9', name: 'Acme Group' }),
          },
          franchiseUser: { create: jest.fn().mockResolvedValue({}) },
          user: { updateMany: userUpdateMany },
        }),
    );

    await expect(service.create(DTO, 'u-pro')).resolves.toEqual(
      expect.objectContaining({ id: 'f-9' }),
    );
  });

  // BE-12: a founding owner can't be anonymised, so founding a franchise
  // cancels a pending account deletion inside the same transaction.
  it('cancels a pending account deletion for the founding owner', async () => {
    const { service, prisma } = makeService(null);
    prisma.franchise.findUnique.mockResolvedValue(null);
    userUpdateMany.mockClear();
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
      cb({
        franchise: {
          create: jest
            .fn()
            .mockResolvedValue({ id: 'f-9', name: 'Acme Group' }),
        },
        franchiseUser: { create: jest.fn().mockResolvedValue({}) },
        user: { updateMany: userUpdateMany },
      }),
    );

    await service.create(DTO, 'u-pro');

    expect(userUpdateMany).toHaveBeenCalledWith({
      where: { id: 'u-pro', deletionRequestedAt: { not: null } },
      data: { deletionRequestedAt: null },
    });
  });
});

describe('FranchiseService.create — logo handling', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';

  function arrangeCreate() {
    const ctx = makeService(null);
    const franchiseCreate = jest
      .fn()
      .mockResolvedValue({ id: 'f-9', name: 'Acme Group' });

    ctx.prisma.franchise.findUnique.mockResolvedValue(null);
    ctx.prisma.$transaction.mockImplementation(
      async (cb: (tx: unknown) => unknown) =>
        cb({
          franchise: { create: franchiseCreate },
          franchiseUser: { create: jest.fn().mockResolvedValue({}) },
          user: { updateMany: userUpdateMany },
        }),
    );

    return { ...ctx, franchiseCreate };
  }

  // The regression this guards: `logo: dto.logo` wrote the raw base64 straight
  // into the column, inlining a multi-hundred-KB blob into every franchise row
  // and every list response.
  it('uploads a base64 logo and stores the returned URL, not the blob', async () => {
    const { service, cloudinaryService, franchiseCreate } = arrangeCreate();

    await service.create({ name: 'Acme Group', logo: PNG } as never, 'u-pro');

    expect(cloudinaryService.uploadImage).toHaveBeenCalledWith(
      PNG,
      'franchise-logos',
    );
    expect(franchiseCreate.mock.calls[0][0].data.logo).toBe(
      'https://cdn.test/logo.png',
    );
  });

  it('passes an existing URL through without re-uploading', async () => {
    const { service, cloudinaryService, franchiseCreate } = arrangeCreate();

    await service.create(
      { name: 'Acme Group', logo: 'https://cdn.test/existing.png' } as never,
      'u-pro',
    );

    expect(cloudinaryService.uploadImage).not.toHaveBeenCalled();
    expect(franchiseCreate.mock.calls[0][0].data.logo).toBe(
      'https://cdn.test/existing.png',
    );
  });

  it('rejects a blob: URL, which cannot be fetched server-side', async () => {
    const { service } = arrangeCreate();

    await expect(
      service.create(
        { name: 'Acme Group', logo: 'blob:http://localhost/abc' } as never,
        'u-pro',
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('FranchiseService.resolveReadAccess (BE-33)', () => {
  const franchise = (status: string) => ({
    id: 'f-1',
    ownerId: 'u-founder',
    status,
  });
  const codeOf = async (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: ForbiddenException) => e.getResponse() as Record<string, unknown>,
    );

  it('the founding owner can read a suspended franchise (to reactivate it)', async () => {
    const { service } = makeService({ role: 'franchise_owner' });
    await expect(
      service.resolveReadAccess('u-founder', franchise('suspended')),
    ).resolves.toBe('franchise_owner');
  });

  it('a co-owner of a suspended franchise gets FRANCHISE_INACTIVE with the status', async () => {
    const { service } = makeService({ role: 'franchise_owner' });
    expect(
      await codeOf(
        service.resolveReadAccess('u-coowner', franchise('suspended')),
      ),
    ).toMatchObject({
      code: 'FRANCHISE_INACTIVE',
      details: { status: 'suspended' },
    });
  });

  it('even the founder cannot read a deleted franchise', async () => {
    const { service } = makeService({ role: 'franchise_owner' });
    expect(
      await codeOf(
        service.resolveReadAccess('u-founder', franchise('deleted')),
      ),
    ).toMatchObject({ code: 'FRANCHISE_INACTIVE' });
  });

  it('a non-member learns nothing about the status', async () => {
    const { service } = makeService(null);
    const res = await codeOf(
      service.resolveReadAccess('u-outsider', franchise('suspended')),
    );
    expect(res).toMatchObject({ code: 'FRANCHISE_ACCESS_DENIED' });
    expect(res).not.toHaveProperty('details');
  });

  it('an active franchise returns the member role', async () => {
    const { service } = makeService({ role: 'viewer' });
    await expect(
      service.resolveReadAccess('u-1', franchise('active')),
    ).resolves.toBe('viewer');
  });

  it('validateFranchiseAccess 403s carry codes', async () => {
    const { service } = makeService({ role: 'viewer' });
    expect(
      await codeOf(
        service.validateFranchiseAccess('u-1', 'f-1', ['franchise_owner']),
      ),
    ).toMatchObject({
      code: 'ROLE_REQUIRED',
      details: { requiredRoles: ['franchise_owner'] },
    });
    const outsider = makeService(null);
    expect(
      await codeOf(
        outsider.service.validateFranchiseAccess('u-x', 'f-1', [
          'franchise_owner',
        ]),
      ),
    ).toMatchObject({ code: 'FRANCHISE_ACCESS_DENIED' });
  });
});
