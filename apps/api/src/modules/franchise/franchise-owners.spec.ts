/** Same ESM stubs as `franchise.service.spec.ts`. */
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

import { FranchiseService } from './franchise.service';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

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
 * Franchise co-owners (IDT-14) and franchise-side cache invalidation (IDT-10).
 *
 * Before: "cannot modify another franchise owner" / "cannot remove a franchise
 * owner" made an invited co-owner permanent, while an owner could demote
 * *themselves* and leave the franchise unmanageable.
 */

type FU = { userId: string; role: string; status: string };

/** Pricing v4: the brand and its founder (`companyOutletIds`). */
const brandOf = (ownerId = 'u-1') => ({ id: 'f-1', ownerId });

/** `business.findMany`: the slug read, else the brand's outlets. */
const businessRows =
  (ownerId?: string) =>
  ({ select }: { select: Record<string, boolean> }) =>
    Promise.resolve(select.slug ? [{ slug: 'loc-1' }] : [ownOutlet(ownerId)]);

/** Pricing v4: the founder's own (company) outlet. */
const ownOutlet = (ownerId = 'u-1') => ({
  id: 'b-1',
  name: 'Loc 1',
  status: 'active',
  ownerId,
  franchiseId: 'f-1',
  franchiseRelation: 'company',
});

const makeService = (
  members: FU[],
  franchise: { ownerId?: string; status?: string } = {},
) => {
  const byUser = new Map(members.map((m) => [m.userId, m]));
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
    franchise: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'f-1',
        ownerId: franchise.ownerId ?? 'u-1',
        status: franchise.status ?? 'active',
      }),
      update: jest.fn().mockResolvedValue({ id: 'f-1', name: 'Acme' }),
      findMany: jest.fn().mockResolvedValue([brandOf(franchise.ownerId)]),
    },
    franchiseUser: {
      // validateFranchiseAccess: the caller's own active membership.
      findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(byUser.get(where.userId) ?? null),
      ),
      findUnique: jest.fn(
        ({ where }: { where: { franchiseId_userId: { userId: string } } }) =>
          Promise.resolve(byUser.get(where.franchiseId_userId.userId) ?? null),
      ),
      count: jest.fn(() =>
        Promise.resolve(
          members.filter(
            (m) => m.role === 'franchise_owner' && m.status === 'active',
          ).length,
        ),
      ),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    business: {
      findMany: jest.fn(businessRows(franchise.ownerId)),
      findUnique: jest
        .fn()
        .mockResolvedValue({ slug: 'loc-1', franchiseId: 'f-1' }),
      findFirst: jest.fn().mockResolvedValue({ id: 'b-1', franchiseId: 'f-1' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'al-1' }),
    },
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
    // RX-51: the brand supplier master goes with the franchise.
    brandSupplier: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn(),
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'u-new', email: 'n@x.test' }),
    },
  };
  // Interactive transactions run the callback on the same client.
  prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  const service = new FranchiseService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    cacheManager as never,
  );
  return { service, prisma, store };
};

const owner = (userId: string, status = 'active'): FU => ({
  userId,
  role: 'franchise_owner',
  status,
});

const code = (c: string) => ({ response: { code: c } });

describe('FranchiseService — co-owners (IDT-14 / L7)', () => {
  it('the founding owner can remove a co-owner', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await expect(
      service.removeStaff('f-1', 'u-2', 'u-1'),
    ).resolves.toBeUndefined();
    expect(prisma.franchiseUser.delete).toHaveBeenCalled();
  });

  it('the founding owner can demote a co-owner', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await service.updateStaff('f-1', 'u-2', { role: 'viewer' }, 'u-1');
    expect(prisma.franchiseUser.update).toHaveBeenCalled();
  });

  it('a co-owner cannot remove or demote another co-owner', async () => {
    const { service } = makeService([owner('u-1'), owner('u-2'), owner('u-3')]);

    await expect(
      service.removeStaff('f-1', 'u-3', 'u-2'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_REQUIRED'));
    await expect(
      service.updateStaff('f-1', 'u-3', { status: 'inactive' }, 'u-2'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_REQUIRED'));
  });

  it('nobody can demote, deactivate or remove the founding owner — not even themselves', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await expect(
      service.updateStaff('f-1', 'u-1', { role: 'viewer' }, 'u-1'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_PROTECTED'));
    await expect(
      service.updateStaff('f-1', 'u-1', { status: 'inactive' }, 'u-2'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_PROTECTED'));
    await expect(
      service.removeStaff('f-1', 'u-1', 'u-1'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_PROTECTED'));
    expect(prisma.franchiseUser.update).not.toHaveBeenCalled();
    expect(prisma.franchiseUser.delete).not.toHaveBeenCalled();
  });

  it('a non-owner still cannot manage staff', async () => {
    const { service } = makeService([
      owner('u-1'),
      { userId: 'u-m', role: 'manager', status: 'active' },
    ]);

    await expect(service.removeStaff('f-1', 'u-1', 'u-m')).rejects.toThrow(
      'You do not have permission to perform this action',
    );
  });
});

describe('FranchiseService — owner permission lists are cleared (M2)', () => {
  it('promoting a member to franchise owner clears their permission list', async () => {
    const { service, prisma } = makeService([
      owner('u-1'),
      { userId: 'u-2', role: 'manager', status: 'active' },
    ]);

    await service.updateStaff(
      'f-1',
      'u-2',
      { role: 'franchise_owner', permissions: ['operations:read'] },
      'u-1',
    );

    const [[args]] = prisma.franchiseUser.update.mock.calls as [
      [{ data: { permissions?: string[] } }],
    ];
    expect(args.data.permissions).toEqual([]);
  });

  it('inviting a co-owner stores no permission list', async () => {
    const { service, prisma } = makeService([owner('u-1')]);
    prisma.franchiseUser.findUnique.mockResolvedValue(null);

    await service.inviteStaff(
      'f-1',
      { email: 'n@x.test', role: 'franchise_owner', permissions: ['x:y'] },
      'u-1',
    );

    const [[args]] = prisma.franchiseUser.create.mock.calls as [
      [{ data: { permissions: string[] } }],
    ];
    expect(args.data.permissions).toEqual([]);
  });
});

describe('FranchiseService — franchise status (M1)', () => {
  it.each(['suspended', 'deleted'])(
    'a %s franchise refuses its members',
    async (status) => {
      const { service } = makeService([owner('u-1')], { status });

      await expect(service.getStaff('f-1', 'u-1')).rejects.toMatchObject(
        code('FRANCHISE_INACTIVE'),
      );
      expect(await service.checkUserAccess('u-1', 'f-1')).toBe(false);
      expect(await service.getUserRole('u-1', 'f-1')).toBeNull();
    },
  );

  it('the owner can reactivate a suspended franchise, and access caches are dropped', async () => {
    const { service, prisma, store } = makeService([owner('u-1')], {
      status: 'suspended',
    });
    prisma.franchiseUser.findMany.mockResolvedValue([{ userId: 'u-2' }]);
    store.set(accessCacheKeys.membership('u-2', 'b-1'), { role: 'staff' });

    await service.update('f-1', { status: 'active' }, 'u-1');

    expect(prisma.franchise.update).toHaveBeenCalled();
    expect(store.has(accessCacheKeys.membership('u-2', 'b-1'))).toBe(false);
  });

  it('a deleted franchise cannot be updated', async () => {
    const { service } = makeService([owner('u-1')], { status: 'deleted' });

    await expect(
      service.update('f-1', { status: 'active' }, 'u-1'),
    ).rejects.toMatchObject(code('FRANCHISE_INACTIVE'));
  });
});

describe('FranchiseService — access-cache invalidation (IDT-10)', () => {
  const key = accessCacheKeys.membership('u-2', 'b-1');

  it('removing staff drops their access at every location', async () => {
    const { service, store } = makeService([
      owner('u-1'),
      { userId: 'u-2', role: 'manager', status: 'active' },
    ]);
    store.set(key, { role: 'staff' });

    await service.removeStaff('f-1', 'u-2', 'u-1');

    expect(store.has(key)).toBe(false);
  });

  it('updating staff drops their access at every location', async () => {
    const { service, store } = makeService([
      owner('u-1'),
      { userId: 'u-2', role: 'manager', status: 'active' },
    ]);
    store.set(key, { role: 'staff' });

    await service.updateStaff('f-1', 'u-2', { status: 'inactive' }, 'u-1');

    expect(store.has(key)).toBe(false);
  });

  it('unlinking a location drops the old franchise members’ access to it', async () => {
    const { service, prisma, store } = makeService([owner('u-1')]);
    prisma.franchiseUser.findMany.mockResolvedValue([{ userId: 'u-2' }]);
    prisma.business.findUnique.mockResolvedValue({
      slug: 'loc-1',
      franchiseId: null,
    });
    store.set(key, { role: 'staff' });

    await service.removeBusiness('f-1', 'b-1', 'u-1');

    expect(store.has(key)).toBe(false);
    expect(store.has(accessCacheKeys.businessFeatures('b-1'))).toBe(false);
  });
});

describe('FranchiseService — membership changes are conditional in the transaction (LOC-1)', () => {
  it('an outlet that moved to another franchise meanwhile is not unlinked (404, no bump)', async () => {
    const { service, prisma } = makeService([owner('u-1')]);
    prisma.business.updateMany.mockResolvedValue({ count: 0 });
    const bump = jest.fn();
    (service as unknown as { catalog: unknown }).catalog = {
      lockBrandCatalogsInTx: jest.fn(),
      bumpRevisionInTx: bump,
    };
    await expect(service.removeBusiness('f-1', 'b-1', 'u-1')).rejects.toThrow(
      /not found in this franchise/,
    );
    expect(prisma.business.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'b-1', franchiseId: 'f-1' } }),
    );
    expect(bump).not.toHaveBeenCalled();
  });
});

describe('FranchiseService — delete and status are founder-only (R2-M2)', () => {
  it('a co-owner cannot delete the franchise', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await expect(service.delete('f-1', 'u-2')).rejects.toMatchObject(
      code('FOUNDING_OWNER_REQUIRED'),
    );
    expect(prisma.franchise.update).not.toHaveBeenCalled();
  });

  it('a co-owner cannot suspend the franchise', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await expect(
      service.update('f-1', { status: 'suspended' }, 'u-2'),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_REQUIRED'));
    expect(prisma.franchise.update).not.toHaveBeenCalled();
  });

  it('a co-owner can still edit non-status fields', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await service.update('f-1', { name: 'Renamed' }, 'u-2');
    expect(prisma.franchise.update).toHaveBeenCalled();
  });

  it('the founder can suspend and delete', async () => {
    const { service, prisma } = makeService([owner('u-1'), owner('u-2')]);

    await service.update('f-1', { status: 'suspended' }, 'u-1');
    await service.delete('f-1', 'u-1');
    expect(prisma.franchise.update).toHaveBeenCalledTimes(2);
  });
});

describe('FranchiseService.removeBusiness — a warehouse stays in its brand (RX-08)', () => {
  it('refuses with 409 WAREHOUSE_STAYS_IN_BRAND, nothing unlinked', async () => {
    const { service, prisma } = makeService([owner('u-1')]);
    prisma.business.findFirst.mockResolvedValue({
      id: 'b-dc',
      franchiseId: 'f-1',
      businessKind: 'warehouse',
    });
    const err = await service
      .removeBusiness('f-1', 'b-dc', 'u-1')
      .catch((e: unknown) => e);
    expect((err as { getResponse(): unknown }).getResponse()).toMatchObject({
      code: 'WAREHOUSE_STAYS_IN_BRAND',
    });
    expect(prisma.business.updateMany).not.toHaveBeenCalled();
  });
});
