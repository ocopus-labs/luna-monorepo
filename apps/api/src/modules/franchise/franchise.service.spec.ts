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

// RX-36: every outlet is on Enterprise here (coverage has its own specs).
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn((_p: unknown, ids: readonly string[]) =>
      Promise.resolve(
        new Map(
          ids.map((id) => [
            id,
            {
              businessId: id,
              state: 'covered',
              via: 'plan',
              scope: 'franchise',
              graceUntil: null,
            },
          ]),
        ),
      ),
    ),
  };
});

/**
 * Franchise authorization.
 *
 * These endpoints were reachable cross-tenant by any authenticated user who
 * knew a franchise UUID — they took no userId and never checked membership.
 * These tests pin the fix: every franchise-id-scoped method must reject a
 * non-member, reads are open to any active member, and mutations are
 * owner-only. `pushMenuToLocations` (now the CAT-8b link-to-brand alias)
 * gets extra coverage because it reaches every location.
 */

type Role = 'franchise_owner' | 'manager' | 'viewer';

/** `tx.user.updateMany` in franchise creation (cancels a pending deletion). */
const userUpdateMany = jest.fn().mockResolvedValue({ count: 0 });

/** The brand's one active location. */
const LOCATION = { id: 'b-1', name: 'Location 1', status: 'active' };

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
      findMany: jest.fn().mockResolvedValue([]),
    },
    business: {
      findMany: jest.fn().mockResolvedValue([LOCATION]),
      // QA ONB-4: the brand's oldest store (none by default).
      findFirst: jest.fn().mockResolvedValue(null),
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
    catalogHead: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
    franchiseAuditLog: {
      create: jest.fn().mockResolvedValue({ id: 'fa-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseUserOutlet: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseInvite: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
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
    expect(prisma.catalogHead.updateMany).not.toHaveBeenCalled();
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
  // The owner's call is the CAT-8b link-to-brand alias:
  // franchise-link-brand.spec.ts.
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
      // RX-35: the franchise audit row commits with the outlet.
      inTx: expect.any(Function),
    });
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    'a new retail outlet follows the brand: sibling pricesIncludeTax %s -> %s (QA ONB-4)',
    async (stored, expected) => {
      const { service, prisma, businessService } = makeService({
        role: 'franchise_owner',
      });
      businessService.create.mockResolvedValue({ id: 'biz-9' });
      prisma.business.findFirst.mockResolvedValue({
        settings:
          stored === undefined ? {} : { tax: { pricesIncludeTax: stored } },
      });
      const dto = { ...(DTO as object), type: 'retail' } as never;

      await service.createBusiness('f-1', dto, 'u-owner');

      expect(prisma.business.findFirst).toHaveBeenCalledWith({
        where: {
          franchiseId: 'f-1',
          type: 'retail',
          currency: 'INR',
          status: { not: 'deleted' },
          NOT: { businessKind: 'warehouse' },
        },
        select: { settings: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(businessService.create).toHaveBeenCalledWith(
        dto,
        'u-owner',
        expect.objectContaining({ pricesIncludeTax: expected }),
      );
    },
  );

  it('the brand’s first outlet gets the type default (no override passed)', async () => {
    const { service, businessService } = makeService({
      role: 'franchise_owner',
    });
    businessService.create.mockResolvedValue({ id: 'biz-9' });
    const dto = { ...(DTO as object), type: 'retail' } as never;

    await service.createBusiness('f-1', dto, 'u-owner');

    expect(businessService.create.mock.calls[0][2]).not.toHaveProperty(
      'pricesIncludeTax',
    );
  });

  it('does not write the restaurant row itself', async () => {
    const { service, prisma, businessService } = makeService({
      role: 'franchise_owner',
    });
    businessService.create.mockResolvedValue({ id: 'biz-9' });

    await service.createBusiness('f-1', DTO, 'u-owner');

    // The single create path is BusinessService's -- a second one here is how
    // the two diverged in the first place.
    expect(prisma.business.create).not.toHaveBeenCalled();
  });

  it('passes a warehouse kind through, so the HQ can create its warehouse (RX-08)', async () => {
    const { service, businessService } = makeService({
      role: 'franchise_owner',
    });
    businessService.create.mockResolvedValue({ id: 'biz-dc' });
    const dto = {
      ...(DTO as object),
      type: 'retail',
      businessKind: 'warehouse',
    } as never;

    await service.createBusiness('f-1', dto, 'u-owner');

    expect(businessService.create).toHaveBeenCalledWith(
      dto,
      'u-owner',
      expect.objectContaining({ franchiseId: 'f-1', configSource: 'hybrid' }),
    );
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
          franchiseAuditLog: { create: jest.fn().mockResolvedValue({}) },
        }),
    );

    await expect(service.create(DTO, 'u-pro')).resolves.toEqual(
      expect.objectContaining({ id: 'f-9' }),
    );
  });

  // RX-38: the web wizard offers the plans only on this code.
  it('refuses with FEATURE_NOT_IN_PLAN', async () => {
    const { service, subscriptionService } = makeService(null);
    subscriptionService.checkMultiLocationAccess.mockResolvedValue({
      allowed: false,
    });
    await expect(service.create(DTO, 'u-free')).rejects.toMatchObject({
      response: {
        code: 'FEATURE_NOT_IN_PLAN',
        // Pricing v4: a new brand is a same-owner company (Growth+).
        details: { feature: 'company', requiredTier: 'GROWTH' },
      },
    });
  });

  // RX-38: `/franchise/new` is the create wizard, and a name with no Latin
  // letters used to give an empty slug.
  it.each([
    ['New', 'new-brand'],
    ['Join', 'join-brand'],
    ['चाय घर', 'brand'],
    ['Acme Group', 'acme-group'],
  ])('gives "%s" the slug %s', async (name, slug) => {
    const { service, prisma, subscriptionService } = makeService(null);
    subscriptionService.checkMultiLocationAccess.mockResolvedValue({
      allowed: true,
    });
    prisma.franchise.findUnique.mockResolvedValue(null);
    const create = jest.fn().mockResolvedValue({ id: 'f-9', name });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
      cb({
        franchise: { create },
        franchiseUser: { create: jest.fn().mockResolvedValue({}) },
        user: { updateMany: userUpdateMany },
        franchiseAuditLog: { create: jest.fn().mockResolvedValue({}) },
      }),
    );
    await service.create({ name }, 'u-pro');
    const [arg] = create.mock.calls[0] as [{ data: { slug: string } }];
    expect(arg.data.slug).toBe(slug);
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
        franchiseAuditLog: { create: jest.fn().mockResolvedValue({}) },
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
          franchiseAuditLog: { create: jest.fn().mockResolvedValue({}) },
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

// RX-38: the brand list's brand-wide counts are the owners' only; an area
// manager's HQ scope is smaller than the brand.
describe('FranchiseService.getUserFranchises', () => {
  it('keeps _count for owners and drops it for everyone else', async () => {
    const { service, prisma } = makeService(null);
    const row = (id: string) => ({
      id,
      name: id,
      slug: id,
      _count: { businesses: 8, staff: 3 },
    });
    prisma.franchiseUser.findMany.mockResolvedValue([
      { role: 'franchise_owner', franchise: row('f-own') },
      { role: 'area_manager', franchise: row('f-area') },
      { role: 'manager', franchise: row('f-legacy') },
    ]);
    const list = (await service.getUserFranchises('u1')) as Array<
      Record<string, unknown>
    >;
    expect(list[0]).toMatchObject({
      userRole: 'franchise_owner',
      _count: { businesses: 8 },
    });
    expect(list[1]).toEqual({
      id: 'f-area',
      name: 'f-area',
      slug: 'f-area',
      userRole: 'area_manager',
    });
    expect(list[2]).not.toHaveProperty('_count');
    expect(list[2]).toMatchObject({ userRole: 'viewer' });
  });
});
