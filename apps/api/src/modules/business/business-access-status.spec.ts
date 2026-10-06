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
    restaurant: {
      findUnique: jest.fn().mockResolvedValue(business),
      findFirst: jest.fn().mockResolvedValue(business),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...business, ...data }),
      ),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ banned: false }) },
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
    subscription: { findFirst: jest.fn().mockResolvedValue(null) },
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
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
    const [{ data }] = prisma.restaurant.update.mock.calls[0] as [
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

describe('BusinessService.update — type change busts the guard feature cache (IDT-28)', () => {
  it('deletes biz-features when the type changes', async () => {
    const { service, cacheManager } = makeService({});
    jest
      .spyOn(service as never, 'revalidateFeaturesForType' as never)
      .mockResolvedValue(undefined as never);

    await service.update('b-1', { type: 'salon' }, 'u-1');

    expect(cacheManager.del).toHaveBeenCalledWith('biz-features:b-1');
  });
});

describe('BusinessService — franchise fallback on /business/:id (IDT-13)', () => {
  const franchised = { franchiseId: 'f-1', businessUsers: [] };

  it('maps a franchise manager to viewer', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'manager',
    });

    const result = await service.findByIdWithAccess('u-1', 'b-1');
    expect(result?.role).toBe('viewer');
  });

  it('keeps a franchise owner', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'franchise_owner',
    });

    const result = await service.findByIdWithAccess('u-1', 'b-1');
    expect(result?.role).toBe('franchise_owner');
  });

  it('a suspended direct member gets nothing through franchise viewer access', async () => {
    const { service } = makeService({
      business: franchised,
      franchiseRole: 'manager',
      inactiveDirectRow: true,
    });

    await expect(service.findByIdWithAccess('u-1', 'b-1')).resolves.toBeNull();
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

describe('BusinessController — /business/:id mutations respect status (IDT-03)', () => {
  const session = { user: { id: 'u-owner' } } as never;

  const makeController = (status: string, role = 'restaurant_owner') => {
    const businessService = {
      findByIdWithAccess: jest
        .fn()
        .mockResolvedValue({ business: { id: 'b-1', status }, role }),
      update: jest.fn().mockResolvedValue({}),
      updateSettings: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    return {
      controller: new BusinessController(businessService as never, {} as never),
      businessService,
    };
  };

  it.each([
    ['suspended', 'BUSINESS_SUSPENDED'],
    ['deleted', 'BUSINESS_DELETED'],
  ])('refuses PATCH on a %s business', async (status, code) => {
    const { controller, businessService } = makeController(status);

    await expect(
      controller.update('b-1', { name: 'x' }, session),
    ).rejects.toMatchObject({ response: { code } });
    expect(businessService.update).not.toHaveBeenCalled();
  });

  it('allows PATCH on an active business', async () => {
    const { controller, businessService } = makeController('active');

    await controller.update('b-1', { name: 'x' }, session);
    expect(businessService.update).toHaveBeenCalled();
  });

  it('a franchise manager (now viewer) cannot PATCH settings', async () => {
    const { controller } = makeController('active', 'viewer');

    await expect(controller.updateSettings('b-1', {}, session)).rejects.toThrow(
      'You do not have permission to perform this action',
    );
  });
});
