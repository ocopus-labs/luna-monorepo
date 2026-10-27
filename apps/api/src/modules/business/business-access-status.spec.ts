/**
 * Same ESM stubs as `business.service.spec.ts`: `src/lib/common` re-exports
 * `@thallesp/nestjs-better-auth`, which ts-jest cannot load.
 */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    Hook: noopDecorator,
    BeforeHook: noopDecorator,
    AfterHook: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BusinessService } from './business.service';
import { BusinessController } from './business.controller';
import { UpdateBusinessDto } from './dto';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

/**
 * IDT-03 (business status), IDT-13 (franchise roles on `/business/:id`) and
 * the business-side invalidations of IDT-10 / IDT-28.
 */

const makeCache = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    cacheManager: {
      get: jest.fn((k: string) => Promise.resolve(store.get(k))),
      set: jest.fn((k: string, v: unknown) => {
        store.set(k, v);
        return Promise.resolve();
      }),
      del: jest.fn((k: string) => {
        store.delete(k);
        return Promise.resolve();
      }),
    },
  };
};

const makeService = (opts: {
  business?: Record<string, unknown>;
  directMembers?: { userId: string }[];
  franchiseRole?: string | null;
  inactiveDirectRow?: boolean;
  directRole?: string;
}) => {
  const { store, cacheManager } = makeCache();
  const business = {
    id: 'b-1',
    slug: 'acme',
    type: 'restaurant',
    status: 'active',
    franchiseId: null,
    settings: {},
    enabledFeatures: ['pos', 'orders', 'customers'],
    businessUsers: [],
    ...opts.business,
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue(business),
      findFirst: jest.fn().mockResolvedValue(business),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...business, ...data }),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
    franchiseInvite: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { status?: unknown } }) =>
        Promise.resolve(
          where.status === 'active' && opts.directRole
            ? { id: 'bu-1', role: opts.directRole, permissions: [] }
            : typeof where.status === 'object' && opts.inactiveDirectRow
              ? { id: 'bu-suspended' }
              : null,
        ),
      ),
      findMany: jest.fn().mockResolvedValue(opts.directMembers ?? []),
    },
    franchiseUser: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.franchiseRole
            ? { role: opts.franchiseRole, permissions: [] }
            : null,
        ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    subscriptionPlan: { findUnique: jest.fn().mockResolvedValue(null) },
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn((arg: unknown) =>
      Array.isArray(arg)
        ? Promise.all(arg)
        : (arg as (tx: unknown) => unknown)(prisma),
    ),
  };
  const service = new BusinessService(
    prisma as never,
    {} as never,
    {} as never,
    { create: jest.fn().mockResolvedValue(undefined) } as never,
    cacheManager as never,
  );
  return { service, prisma, store, cacheManager };
};

describe('UpdateBusinessDto — status is not owner-writable (IDT-03)', () => {
  it('rejects a body that sets status', async () => {
    const dto = plainToInstance(UpdateBusinessDto, { status: 'active' });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toContain('status');
  });

  it('accepts a body without it', async () => {
    const dto = plainToInstance(UpdateBusinessDto, { name: 'Renamed' });
    const errors = await validate(dto, { skipMissingProperties: true });
    expect(errors.map((e) => e.property)).not.toContain('status');
  });

  it('the service never copies status even if it reached it', async () => {
    const { service, prisma } = makeService({});
    // As if the whitelist had let it through: typed loosely on purpose.
    const body: Record<string, unknown> = { status: 'active' };
    await service.update('b-1', body, 'u-1');
    const [{ data }] = prisma.business.update.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(data).not.toHaveProperty('status');
  });
});

describe('BusinessService.delete — every member loses access (IDT-03 / IDT-10)', () => {
  it('drops the status entry and every member’s cached access', async () => {
    const { service, store } = makeService({
      directMembers: [{ userId: 'u-owner' }, { userId: 'u-staff' }],
    });
    store.set(accessCacheKeys.businessFeatures('b-1'), { status: 'active' });
    store.set(accessCacheKeys.membership('u-staff', 'b-1'), { role: 'staff' });
    store.set(accessCacheKeys.userBusinesses('u-staff'), []);

    await service.delete('b-1', 'u-owner');

    expect(store.has(accessCacheKeys.businessFeatures('b-1'))).toBe(false);
    expect(store.has(accessCacheKeys.membership('u-staff', 'b-1'))).toBe(false);
    expect(store.has(accessCacheKeys.userBusinesses('u-staff'))).toBe(false);
  });
});

describe('BusinessService.delete — closing period (compliance PR-3)', () => {
  const DAY = 86_400_000;

  it('starts a 30-day closing period as the owner, and keeps the dates on a repeat', async () => {
    const { service, prisma } = makeService({});
    const now = new Date('2026-10-18T00:00:00Z');
    const { closingPurgeAfter } = await service.delete('b-1', 'u-owner', now);
    expect(closingPurgeAfter.getTime()).toBe(now.getTime() + 30 * DAY);
    const [{ data }] = prisma.business.update.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(data).toEqual({
      status: 'deleted',
      closingRequestedAt: now,
      closingRequestedBy: 'u-owner',
      closingSource: 'owner',
      closingPurgeAfter,
    });

    const again = makeService({
      business: { status: 'deleted', closingPurgeAfter },
    });
    await expect(
      again.service.delete('b-1', 'u-owner', new Date(now.getTime() + DAY)),
    ).resolves.toEqual({ closingPurgeAfter });
    expect(again.prisma.business.update).not.toHaveBeenCalled();
  });

  it('CH-3b: closes and revokes pending transfer invites in one transaction', async () => {
    const { service, prisma } = makeService({});
    await service.delete('b-1', 'u-owner');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const [ops] = prisma.$transaction.mock.calls[0] as [unknown[]];
    expect(Array.isArray(ops)).toBe(true);
    expect(ops).toHaveLength(2);
    expect(prisma.business.update).toHaveBeenCalledTimes(1);
    expect(prisma.franchiseInvite.updateMany).toHaveBeenCalledWith({
      where: { businessId: 'b-1', kind: 'transfer', status: 'pending' },
      data: { status: 'revoked' },
    });
  });

  it('CH-3b: a failed closing transaction busts no cache', async () => {
    const { service, prisma, cacheManager } = makeService({});
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
    await expect(service.delete('b-1', 'u-owner')).rejects.toThrow('db down');
    expect(cacheManager.del).not.toHaveBeenCalled();
  });

  it('cancels an owner closure inside the period and restores the business', async () => {
    const now = new Date('2026-10-18T00:00:00Z');
    const { service, prisma } = makeService({
      business: {
        status: 'deleted',
        closingSource: 'owner',
        closingPurgeAfter: new Date(now.getTime() + DAY),
        piiErasedAt: null,
      },
    });
    await service.cancelClosing('b-1', 'u-owner', now);
    const [{ where, data }] = prisma.business.updateMany.mock.calls[0] as [
      { where: Record<string, unknown>; data: Record<string, unknown> },
    ];
    // Conditional on still closing, so it can't race the offboarding erase.
    expect(where).toEqual({
      id: 'b-1',
      status: 'deleted',
      piiErasedAt: null,
      closingSource: 'owner',
      closingPurgeAfter: { gt: now },
    });
    expect(data).toMatchObject({ status: 'active', closingPurgeAfter: null });
  });

  it('refuses when the erase won the race (the conditional update matches nothing)', async () => {
    const now = new Date('2026-10-18T00:00:00Z');
    const { service, prisma } = makeService({
      business: {
        status: 'deleted',
        closingSource: 'owner',
        closingPurgeAfter: new Date(now.getTime() + DAY),
        piiErasedAt: null,
      },
    });
    prisma.business.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.cancelClosing('b-1', 'u-owner', now),
    ).rejects.toMatchObject({
      response: { code: 'BUSINESS_CLOSING_ENDED' },
    });
  });

  it.each([
    [
      'not closing',
      { status: 'active', closingPurgeAfter: null },
      'BUSINESS_NOT_CLOSING',
    ],
    [
      'past the period',
      {
        status: 'deleted',
        closingSource: 'owner',
        closingPurgeAfter: new Date(0),
      },
      'BUSINESS_CLOSING_ENDED',
    ],
    [
      'already erased',
      {
        status: 'deleted',
        closingSource: 'owner',
        closingPurgeAfter: new Date(Date.now() + 9e9),
        piiErasedAt: new Date(),
      },
      'BUSINESS_CLOSING_ENDED',
    ],
    [
      'closed by an admin',
      {
        status: 'deleted',
        closingSource: 'admin',
        closingPurgeAfter: new Date(Date.now() + 9e9),
      },
      'BUSINESS_CLOSED_BY_ADMIN',
    ],
  ])('refuses to cancel a business %s', async (_l, business, code) => {
    const { service, prisma } = makeService({ business });
    await expect(service.cancelClosing('b-1', 'u-owner')).rejects.toMatchObject(
      {
        response: { code },
      },
    );
    expect(prisma.business.updateMany).not.toHaveBeenCalled();
  });
});

describe('BusinessService.update — type change busts the guard feature cache (IDT-28)', () => {
  it('deletes biz-features when the type changes', async () => {
    const { service, cacheManager } = makeService({});

    await service.update('b-1', { type: 'salon' }, 'u-1');

    expect(cacheManager.del).toHaveBeenCalledWith('biz-features:v4:b-1');
  });
});

describe('BusinessService — franchise fallback on /business/:id (IDT-13)', () => {
  const franchised = { franchiseId: 'f-1', businessUsers: [] };

  // Business VIEWER was removed (2026-10-07): a non-owner franchise member
  // has no location access without a direct membership.
  it.each(['manager', 'viewer'])(
    'gives a franchise %s no location access',
    async (franchiseRole) => {
      const { service } = makeService({ business: franchised, franchiseRole });

      await expect(
        service.findByIdWithAccess('u-1', 'b-1'),
      ).resolves.toBeNull();
    },
  );

  it('keeps a franchise owner', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'franchise_owner',
    });

    const result = await service.findByIdWithAccess('u-1', 'b-1');
    expect(result?.role).toBe('franchise_owner');
  });

  it('a franchise owner with a suspended direct row keeps owner access (H2)', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'franchise_owner',
      inactiveDirectRow: true,
    });

    const result = await service.findByIdWithAccess('u-1', 'b-1');
    expect(result?.role).toBe('franchise_owner');
  });

  it('a franchise owner added as staff resolves as franchise owner (H2)', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'franchise_owner',
      directRole: 'staff',
    });

    const result = await service.findByIdWithAccess('u-1', 'b-1');
    expect(result?.role).toBe('franchise_owner');
  });
});

/**
 * The `/business/:businessId` mutations used to check status and role by hand
 * (`validateBusinessAccess`) because their param was `id`, which
 * `BusinessAccessGuard` ignores. They now name the param `businessId`, so the
 * guard resolves membership, refuses a suspended/deleted business (IDT-03,
 * covered by business-access.guard.spec) and enforces `@BusinessRoles`; and
 * the capability manifest sees each role floor (BE-SET-01).
 */
describe('BusinessController — /business/:businessId mutations are guard-scoped (IDT-03, BE-SET-01)', () => {
  const proto = BusinessController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const roles = (method: string) =>
    Reflect.getMetadata('businessRoles', proto[method]) as string[] | undefined;
  const path = (method: string) =>
    Reflect.getMetadata('path', proto[method]) as string;

  it.each([
    ['update', ':businessId'],
    ['updateSettings', ':businessId/settings'],
    ['updateLogo', ':businessId/logo'],
    ['delete', ':businessId'],
  ])('%s is routed on :businessId (%s)', (method, expected) => {
    expect(path(method)).toBe(expected);
  });

  it('identity, logo and delete are owners only', () => {
    for (const m of ['update', 'updateLogo', 'delete']) {
      expect(roles(m)).toEqual([
        'restaurant_owner',
        'franchise_owner',
        'super_admin',
      ]);
    }
  });

  it('settings add managers; staff and accountants are refused by the guard', () => {
    expect(roles('updateSettings')).toEqual([
      'restaurant_owner',
      'franchise_owner',
      'manager',
      'super_admin',
    ]);
    expect(roles('updateSettings')).not.toContain('staff');
    expect(roles('updateSettings')).not.toContain('accountant');
  });
});
