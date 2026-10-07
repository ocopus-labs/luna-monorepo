/**
 * `team.service.ts` imports `src/lib/common`, which re-exports decorators from
 * `@thallesp/nestjs-better-auth` — an ESM-only package ts-jest cannot load.
 * Same stub as `franchise.service.spec.ts`; the decorators are metadata-only.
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

import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AddExistingUserDto,
  InviteTeamMemberDto,
  UpdateMemberPermissionsDto,
  UpdateMemberRoleDto,
  UpdateTeamMemberDto,
} from './dto';
import { TeamService, type TeamActor } from './team.service';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

/**
 * Team privilege rules (IDT-02) and access-cache invalidation (IDT-10).
 *
 * `PATCH /team/:id` is open to MANAGER, so these rules live in the service:
 * nobody edits their own row, only owners touch MANAGER-and-above, nobody
 * grants a permission they lack or a role above their own, and the last
 * active owner stays an owner.
 */

type Row = {
  id: string;
  userId: string;
  restaurantId: string;
  role: string;
  status: string;
  permissions: string[];
  joinedAt: Date;
  user: { id: string; name: string | null; email: string; image: null };
};

const row = (
  id: string,
  userId: string,
  role: string,
  status = 'active',
): Row => ({
  id,
  userId,
  restaurantId: 'b-1',
  role,
  status,
  permissions: getRolePermissions(role as never),
  joinedAt: new Date(0),
  user: { id: userId, name: null, email: `${userId}@x.test`, image: null },
});

const OWNER: TeamActor = {
  userId: 'u-owner',
  role: USER_ROLES.RESTAURANT_OWNER,
  permissions: getRolePermissions(USER_ROLES.RESTAURANT_OWNER),
};
const MANAGER: TeamActor = {
  userId: 'u-mgr',
  role: USER_ROLES.MANAGER,
  permissions: getRolePermissions(USER_ROLES.MANAGER),
};

const makeService = (
  rows: Row[],
  activeOwners = 1,
  /** userId -> FranchiseUser.role, for a business in franchise f-1. */
  franchiseRoles: Record<string, string> = {},
) => {
  const franchised = Object.keys(franchiseRoles).length > 0;
  const byId = new Map(rows.map((r) => [r.id, r]));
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
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { id?: string } }) =>
        Promise.resolve(where.id ? (byId.get(where.id) ?? null) : null),
      ),
      update: jest.fn(
        ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
          Promise.resolve({ ...byId.get(where.id), ...data }),
      ),
      delete: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(({ data }: { data: Partial<Row> }) =>
        Promise.resolve({
          ...row('bu-new', String(data.userId), String(data.role)),
          ...data,
        }),
      ),
      count: jest.fn().mockResolvedValue(activeOwners),
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'u-new',
        email: 'new@x.test',
        name: 'New',
      }),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        slug: 'acme',
        name: 'Acme',
        franchiseId: franchised ? 'f-1' : null,
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    franchiseUser: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          franchiseRoles[where.userId]
            ? { role: franchiseRoles[where.userId], permissions: [] }
            : null,
        ),
      ),
    },
  };
  const usage = {
    checkTeamMemberLimit: jest.fn().mockResolvedValue({ allowed: true }),
  };
  const emailQueue = {
    sendNotification: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const service = new TeamService(
    prisma as never,
    usage as never,
    emailQueue as never,
    audit as never,
    cacheManager as never,
  );
  return { service, prisma, cacheManager, store };
};

const code = (c: string) => ({
  response: { code: c },
});

describe('TeamService — self edits (IDT-02)', () => {
  it('a manager cannot grant themselves permissions', async () => {
    const { service, prisma } = makeService([
      row('bu-mgr', 'u-mgr', 'manager'),
    ]);

    await expect(
      service.update(
        'b-1',
        'bu-mgr',
        { permissions: ['billing:refund', 'staff:manage'] },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_SELF_EDIT'));
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });

  it('nobody changes their own role, even an owner', async () => {
    const { service } = makeService([row('bu-fo', 'u-fo', 'franchise_owner')]);
    const fo: TeamActor = { userId: 'u-fo', role: 'franchise_owner' };

    await expect(
      service.updateRole('b-1', 'bu-fo', { role: 'manager' }, fo),
    ).rejects.toMatchObject(code('TEAM_SELF_EDIT'));
    await expect(
      service.updatePermissions('b-1', 'bu-fo', { permissions: [] }, fo),
    ).rejects.toMatchObject(code('TEAM_SELF_EDIT'));
  });
});

describe('TeamService — managers vs managers and above (IDT-02)', () => {
  it('a manager cannot suspend another manager via PATCH', async () => {
    const { service } = makeService([row('bu-2', 'u-2', 'manager')]);

    await expect(
      service.update('b-1', 'bu-2', { status: 'suspended' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_OWNER_REQUIRED'));
  });

  it('a manager cannot change another manager’s role', async () => {
    const { service } = makeService([row('bu-2', 'u-2', 'manager')]);

    await expect(
      service.update('b-1', 'bu-2', { role: 'staff' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_OWNER_REQUIRED'));
  });

  it('a manager cannot edit a franchise_owner row', async () => {
    const { service } = makeService([row('bu-fo', 'u-fo', 'franchise_owner')]);

    await expect(
      service.update('b-1', 'bu-fo', { status: 'suspended' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_TARGET_SENIOR'));
  });

  it('an owner can change a manager’s role and status', async () => {
    const { service } = makeService([row('bu-2', 'u-2', 'manager')]);

    await expect(
      service.update(
        'b-1',
        'bu-2',
        { role: 'staff', status: 'suspended' },
        OWNER,
      ),
    ).resolves.toMatchObject({ role: 'staff', status: 'suspended' });
  });

  it('a manager can still suspend a staff member', async () => {
    const { service } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.update('b-1', 'bu-s', { status: 'suspended' }, MANAGER),
    ).resolves.toMatchObject({ status: 'suspended' });
  });
});

describe('TeamService — escalation (IDT-02)', () => {
  it('a manager cannot grant a staff member a permission the manager lacks', async () => {
    const { service } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.update(
        'b-1',
        'bu-s',
        { permissions: ['billing:refund'] },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_PERMISSION_ESCALATION'));
  });

  it('the cap is the caller’s effective permissions, not their role defaults', async () => {
    const { service } = makeService([row('bu-s', 'u-s', 'staff')]);
    const revoked: TeamActor = {
      ...MANAGER,
      permissions: getRolePermissions(USER_ROLES.MANAGER).filter(
        (p) => p !== 'operations:cancel',
      ),
    };

    await expect(
      service.update(
        'b-1',
        'bu-s',
        { permissions: ['operations:cancel'] },
        revoked,
      ),
    ).rejects.toMatchObject(code('TEAM_PERMISSION_ESCALATION'));
  });

  it('a manager cannot promote staff to manager', async () => {
    const { service } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.update('b-1', 'bu-s', { role: 'manager' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_ROLE_ESCALATION'));
  });

  it('a manager cannot invite a manager, or an accountant with refund rights', async () => {
    const { service } = makeService([]);

    await expect(
      service.inviteByEmail(
        'b-1',
        { email: 'a@x.test', role: 'manager' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_ROLE_ESCALATION'));
    await expect(
      service.inviteByEmail(
        'b-1',
        { email: 'a@x.test', role: 'accountant' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_PERMISSION_ESCALATION'));
  });

  it('a manager cannot add staff carrying custom owner-level permissions', async () => {
    const { service, prisma } = makeService([]);

    await expect(
      service.addExistingUser(
        'b-1',
        {
          userId: 'u-new',
          role: 'staff',
          customPermissions: ['staff:manage', 'billing:refund'],
        },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_PERMISSION_ESCALATION'));
    expect(prisma.businessUser.create).not.toHaveBeenCalled();
  });

  it('an owner can add a manager', async () => {
    const { service } = makeService([]);

    await expect(
      service.addExistingUser(
        'b-1',
        { userId: 'u-new', role: 'manager' },
        OWNER,
      ),
    ).resolves.toMatchObject({ role: 'manager' });
  });
});

describe('TeamService — last active owner', () => {
  it('cannot remove the only active owner', async () => {
    const { service, prisma } = makeService(
      [row('bu-o', 'u-o2', 'restaurant_owner')],
      1,
    );
    const fo: TeamActor = { userId: 'u-fo', role: 'franchise_owner' };

    await expect(service.remove('b-1', 'bu-o', fo)).rejects.toMatchObject(
      code('LAST_OWNER'),
    );
    expect(prisma.businessUser.delete).not.toHaveBeenCalled();
  });

  it('counts only active owners', async () => {
    const { service, prisma } = makeService(
      [row('bu-o', 'u-o2', 'restaurant_owner')],
      1,
    );
    const fo: TeamActor = { userId: 'u-fo', role: 'franchise_owner' };

    await service.remove('b-1', 'bu-o', fo).catch(() => undefined);
    const [[args]] = prisma.businessUser.count.mock.calls as [
      [{ where: { status?: string } }],
    ];
    expect(args.where.status).toBe('active');
  });

  it('cannot demote the only active owner', async () => {
    const { service } = makeService(
      [row('bu-o', 'u-o2', 'restaurant_owner')],
      1,
    );
    const fo: TeamActor = { userId: 'u-fo', role: 'franchise_owner' };

    await expect(
      service.updateRole('b-1', 'bu-o', { role: 'manager' }, fo),
    ).rejects.toMatchObject(code('LAST_OWNER'));
  });

  it('can remove a co-owner when another active owner remains', async () => {
    const { service, prisma } = makeService(
      [row('bu-o', 'u-o2', 'restaurant_owner')],
      2,
    );

    await expect(service.remove('b-1', 'bu-o', OWNER)).resolves.toBeUndefined();
    expect(prisma.businessUser.delete).toHaveBeenCalled();
  });

  it('a restaurant owner cannot remove a more senior franchise owner', async () => {
    const { service } = makeService(
      [row('bu-fo', 'u-fo', 'franchise_owner')],
      2,
    );

    await expect(service.remove('b-1', 'bu-fo', OWNER)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('TeamService — access-cache invalidation (IDT-10)', () => {
  const memberKey = accessCacheKeys.membership('u-s', 'b-1');
  const switcherKey = accessCacheKeys.userBusinesses('u-s');

  it.each([
    ['remove', (s: TeamService) => s.remove('b-1', 'bu-s', OWNER)],
    ['suspend', (s: TeamService) => s.suspend('b-1', 'bu-s', OWNER)],
    [
      'role change',
      (s: TeamService) =>
        s.updateRole('b-1', 'bu-s', { role: 'accountant' }, OWNER),
    ],
    [
      'permission change',
      (s: TeamService) =>
        s.updatePermissions(
          'b-1',
          'bu-s',
          { permissions: ['operations:read'] },
          OWNER,
        ),
    ],
    [
      'PATCH',
      (s: TeamService) =>
        s.update('b-1', 'bu-s', { status: 'inactive' }, OWNER),
    ],
  ])('%s drops the member’s cached access', async (_label, act) => {
    const { service, store } = makeService([row('bu-s', 'u-s', 'staff')]);
    store.set(memberKey, { role: 'staff' });
    store.set(switcherKey, []);

    await act(service);

    expect(store.has(memberKey)).toBe(false);
    expect(store.has(switcherKey)).toBe(false);
    expect(store.get(accessCacheKeys.contextVersion('acme'))).toBe(1);
  });

  it('reactivate drops the member’s cached access', async () => {
    const { service, store } = makeService([
      row('bu-s', 'u-s', 'staff', 'suspended'),
    ]);
    store.set(switcherKey, []);

    await service.reactivate('b-1', 'bu-s', OWNER);

    expect(store.has(switcherKey)).toBe(false);
  });

  it('adding a member drops their switcher list', async () => {
    const { service, store } = makeService([]);
    store.set(accessCacheKeys.userBusinesses('u-new'), []);

    await service.addExistingUser(
      'b-1',
      { userId: 'u-new', role: 'staff' },
      OWNER,
    );

    expect(store.has(accessCacheKeys.userBusinesses('u-new'))).toBe(false);
  });

  it('a refused change invalidates nothing', async () => {
    const { service, cacheManager } = makeService([
      row('bu-mgr', 'u-mgr', 'manager'),
    ]);

    await service
      .update('b-1', 'bu-mgr', { permissions: ['billing:refund'] }, MANAGER)
      .catch(() => undefined);

    expect(cacheManager.del).not.toHaveBeenCalled();
  });
});

describe('TeamService — franchise owners cannot be shadowed (H2)', () => {
  it('a manager cannot add the franchise owner as staff', async () => {
    const { service, prisma } = makeService([], 1, {
      'u-new': 'franchise_owner',
    });

    await expect(
      service.addExistingUser(
        'b-1',
        { userId: 'u-new', role: 'staff' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_FRANCHISE_OUTRANKS'));
    expect(prisma.businessUser.create).not.toHaveBeenCalled();
  });

  it('nor invite them by email', async () => {
    const { service } = makeService([], 1, { 'u-new': 'franchise_owner' });

    await expect(
      service.inviteByEmail(
        'b-1',
        { email: 'new@x.test', role: 'staff' },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_FRANCHISE_OUTRANKS'));
  });

  it('a manager cannot suspend an existing staff row held by the franchise owner', async () => {
    const { service, prisma } = makeService(
      [row('bu-fo', 'u-fo', 'staff')],
      1,
      { 'u-fo': 'franchise_owner' },
    );

    await expect(
      service.update('b-1', 'bu-fo', { status: 'suspended' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_TARGET_SENIOR'));
    await expect(service.suspend('b-1', 'bu-fo', MANAGER)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });

  it('a franchise viewer can still be added as staff', async () => {
    const { service } = makeService([], 1, { 'u-new': 'viewer' });

    await expect(
      service.addExistingUser(
        'b-1',
        { userId: 'u-new', role: 'staff' },
        MANAGER,
      ),
    ).resolves.toMatchObject({ role: 'staff' });
  });
});

describe('Empty permission lists are refused (R2-M1)', () => {
  const errorsFor = async (cls: new () => object, body: object) =>
    (await validate(plainToInstance(cls, body))).map((e) => e.constraints);

  it('PATCH /:id/permissions rejects [] with the suspend hint', async () => {
    const errors = await errorsFor(UpdateMemberPermissionsDto, {
      permissions: [],
    });
    expect(JSON.stringify(errors)).toContain(
      'To remove all access, suspend the member instead.',
    );
  });

  it('PATCH /:id rejects permissions: [] but allows omitting it', async () => {
    expect(
      await errorsFor(UpdateTeamMemberDto, { permissions: [] }),
    ).not.toEqual([]);
    expect(await errorsFor(UpdateTeamMemberDto, { status: 'active' })).toEqual(
      [],
    );
  });

  it('accepts an explicit reset without a list', async () => {
    expect(
      await errorsFor(UpdateMemberPermissionsDto, {
        resetToRoleDefaults: true,
      }),
    ).toEqual([]);
    expect(
      await errorsFor(UpdateMemberPermissionsDto, {
        resetToRoleDefaults: false,
        permissions: [],
      }),
    ).not.toEqual([]);
  });

  it('the service refuses [] even if validation is bypassed', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.updatePermissions('b-1', 'bu-s', { permissions: [] }, OWNER),
    ).rejects.toThrow('To remove all access, suspend the member instead.');
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });

  it('PATCH /:id refuses [] in the service too', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.update('b-1', 'bu-s', { permissions: [] }, OWNER),
    ).rejects.toThrow('To remove all access, suspend the member instead.');
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });

  it('reset stores [] (role defaults) when the caller holds those defaults', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);

    await service.updatePermissions(
      'b-1',
      'bu-s',
      { resetToRoleDefaults: true },
      OWNER,
    );

    const [[args]] = prisma.businessUser.update.mock.calls as unknown as [
      [{ data: { permissions: string[] } }],
    ];
    expect(args.data.permissions).toEqual([]);
  });

  it('a caller cannot reset a member to defaults they do not hold', async () => {
    const { service } = makeService([row('bu-a', 'u-a', 'accountant')]);
    // An accountant's defaults include billing:refund, which a manager lacks.
    await expect(
      service.updatePermissions(
        'b-1',
        'bu-a',
        { resetToRoleDefaults: true },
        MANAGER,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('Team role DTOs reject the removed viewer role (2026-10-07)', () => {
  const errorsFor = async (cls: new () => object, body: object) =>
    (await validate(plainToInstance(cls, body))).map((e) => e.property);

  it.each([
    ['InviteTeamMemberDto', InviteTeamMemberDto, { email: 'a@b.co' }],
    ['AddExistingUserDto', AddExistingUserDto, { userId: 'u-1' }],
    ['UpdateMemberRoleDto', UpdateMemberRoleDto, {}],
    ['UpdateTeamMemberDto', UpdateTeamMemberDto, {}],
  ] as const)('%s refuses role "viewer"', async (_name, cls, base) => {
    expect(await errorsFor(cls, { ...base, role: 'viewer' })).toContain('role');
    expect(await errorsFor(cls, { ...base, role: 'staff' })).not.toContain(
      'role',
    );
  });

  it('the service refuses viewer even if validation is bypassed', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.updateRole('b-1', 'bu-s', { role: 'viewer' } as never, OWNER),
    ).rejects.toThrow();
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });
});
