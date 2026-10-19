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
  ClockOutDto,
  InviteTeamMemberDto,
  SuspendMemberDto,
  UpdateMemberPermissionsDto,
  UpdateMemberRoleDto,
  UpdateTeamMemberDto,
} from './dto';
import { TeamService, type TeamActor } from './team.service';
import { TeamClockService } from './team-clock.service';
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
  const prisma: Record<string, any> = {
    businessUser: {
      findFirst: jest.fn(({ where }: { where: { id?: string } }) =>
        Promise.resolve(where.id ? (byId.get(where.id) ?? null) : null),
      ),
      update: jest.fn(
        ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
          Promise.resolve({ ...byId.get(where.id), ...data }),
      ),
      delete: jest.fn().mockResolvedValue(undefined),
      groupBy: jest.fn().mockResolvedValue([]),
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
        timezone: 'Asia/Kolkata',
        franchiseId: franchised ? 'f-1' : null,
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    franchise: {
      findUnique: jest.fn().mockResolvedValue({ status: 'active' }),
    },
    staffShift: {
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
    },
    shift: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    leaveRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    managerPin: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    pushSubscriptionBusiness: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    teamInvitation: {
      count: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $transaction: jest.fn((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: unknown) => unknown)(prisma)
        : Promise.all(arg as unknown[]),
    ),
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
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const clock = new TeamClockService(prisma as never, audit as never);
  const events = { emit: jest.fn() };
  const service = new TeamService(
    prisma as never,
    audit as never,
    clock,
    cacheManager as never,
    events as never,
  );
  return { service, prisma, cacheManager, store, audit, events };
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
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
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
    expect(prisma.businessUser.delete).not.toHaveBeenCalled();
    expect(prisma.businessUser.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'bu-o' },
        data: expect.objectContaining({ status: 'removed' }),
      }),
    );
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

  it('a refused change invalidates nothing', async () => {
    const { service, cacheManager, events } = makeService([
      row('bu-mgr', 'u-mgr', 'manager'),
    ]);

    await service
      .update('b-1', 'bu-mgr', { permissions: ['billing:refund'] }, MANAGER)
      .catch(() => undefined);

    expect(cacheManager.del).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a role change tells the member’s devices (member:changed, BE-READ-05)', async () => {
    const { service, events } = makeService([row('bu-s', 'u-s', 'staff')]);

    await service.updateRole('b-1', 'bu-s', { role: 'accountant' }, OWNER);

    expect(events.emit).toHaveBeenCalledWith(
      'member.changed',
      expect.objectContaining({
        userId: 'u-s',
        businessId: 'b-1',
        lostAccess: false,
      }),
    );
  });

  it('a suspension tells the member’s devices they lost access', async () => {
    const { service, events } = makeService([row('bu-s', 'u-s', 'staff')]);

    await service.suspend('b-1', 'bu-s', OWNER);

    expect(events.emit).toHaveBeenCalledWith(
      'member.changed',
      expect.objectContaining({ userId: 'u-s', lostAccess: true }),
    );
  });
});

describe('TeamService — franchise owners cannot be shadowed (H2)', () => {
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

describe('BE-TEAM-05: managers assign staff only', () => {
  it('a manager cannot make a staff member an accountant, even with a narrow set', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);

    await expect(
      service.update(
        'b-1',
        'bu-s',
        { role: 'accountant', permissions: ['operations:read'] },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_ROLE_ESCALATION'));
    expect(prisma.businessUser.update).not.toHaveBeenCalled();
  });

  it('an owner can', async () => {
    const { service } = makeService([row('bu-s', 'u-s', 'staff')]);
    await expect(
      service.update('b-1', 'bu-s', { role: 'accountant' }, OWNER),
    ).resolves.toMatchObject({ role: 'accountant' });
  });
});

describe('BE-TEAM-11: removal keeps history', () => {
  it('soft-removes, closes the open clock shift, cancels future shifts and pending leave, drops the PIN', async () => {
    const { service, prisma, audit } = makeService([
      row('bu-s', 'u-s', 'staff'),
    ]);
    prisma.staffShift.findFirst.mockResolvedValue({
      id: 'cs-1',
      clockInAt: new Date(Date.now() - 2 * 3600_000),
    });
    prisma.shift.updateMany.mockResolvedValue({ count: 3 });
    prisma.leaveRequest.updateMany.mockResolvedValue({ count: 1 });

    await service.remove('b-1', 'bu-s', OWNER);

    expect(prisma.businessUser.delete).not.toHaveBeenCalled();
    expect(prisma.businessUser.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'removed',
          removedAt: expect.any(Date),
        }),
      }),
    );
    expect(prisma.staffShift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cs-1', restaurantId: 'b-1', status: 'active' },
        data: expect.objectContaining({
          status: 'completed',
          closedReason: 'removed',
        }),
      }),
    );
    // Only scheduled shifts from today (business timezone) on; past rows stay.
    const shiftArgs = prisma.shift.updateMany.mock.calls[0][0];
    expect(shiftArgs.where).toMatchObject({
      restaurantId: 'b-1',
      businessUserId: 'bu-s',
      status: 'scheduled',
      date: { gte: expect.any(Date) },
    });
    expect(shiftArgs.data).toEqual({ status: 'cancelled' });
    expect(prisma.leaveRequest.updateMany).toHaveBeenCalledWith({
      where: { restaurantId: 'b-1', businessUserId: 'bu-s', status: 'pending' },
      data: { status: 'cancelled' },
    });
    expect(prisma.managerPin.deleteMany).toHaveBeenCalledWith({
      where: { restaurantId: 'b-1', businessUserId: 'bu-s' },
    });
    // Their alerts from this business stop on every device (pwa-brief §6.4).
    expect(prisma.pushSubscriptionBusiness.deleteMany).toHaveBeenCalledWith({
      where: {
        restaurantId: 'b-1',
        subscription: { userId: expect.any(String) },
      },
    });
    const removed = audit.create.mock.calls.find(
      (c: unknown[]) => c[2] === 'REMOVE_MEMBER',
    );
    expect(removed?.[5]).toMatchObject({
      cancelledShifts: 3,
      cancelledLeave: 1,
      closedClockShiftId: 'cs-1',
    });
  });

  it('a removed member reads as not found', async () => {
    const { service } = makeService([row('bu-r', 'u-r', 'staff', 'removed')]);
    await expect(service.findByIdOrFail('b-1', 'bu-r')).rejects.toThrow(
      'not found',
    );
  });

  it('a member losing standing cancels the invitations they sent', async () => {
    const { service, prisma } = makeService([row('bu-m2', 'u-m2', 'manager')]);
    await service.suspend('b-1', 'bu-m2', OWNER);
    expect(prisma.teamInvitation.updateMany).toHaveBeenCalledWith({
      where: {
        restaurantId: 'b-1',
        invitedByUserId: 'u-m2',
        status: 'pending',
      },
      data: { status: 'cancelled', cancelledAt: expect.any(Date) },
    });
  });

  it('suspending closes the open clock shift', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);
    prisma.staffShift.findFirst.mockResolvedValue({
      id: 'cs-2',
      clockInAt: new Date(Date.now() - 3600_000),
    });

    await service.suspend('b-1', 'bu-s', OWNER, 'late again');

    expect(prisma.staffShift.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ closedReason: 'suspended' }),
      }),
    );
  });
});

describe('BE-TEAM-10: leave the business', () => {
  it('any member can leave', async () => {
    const { service, prisma } = makeService([row('bu-s', 'u-s', 'staff')]);
    const staff: TeamActor = {
      userId: 'u-s',
      role: 'staff',
      businessUserId: 'bu-s',
    };

    await expect(service.leave('b-1', staff)).resolves.toBeUndefined();
    expect(prisma.businessUser.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'removed' }),
      }),
    );
  });

  it('the last active owner cannot leave', async () => {
    const { service } = makeService(
      [row('bu-o', 'u-owner', 'restaurant_owner')],
      1,
    );
    await expect(
      service.leave('b-1', { ...OWNER, businessUserId: 'bu-o' }),
    ).rejects.toMatchObject(code('LAST_OWNER'));
  });

  it('franchise-only access has no membership to leave', async () => {
    const { service } = makeService([]);
    await expect(
      service.leave('b-1', { userId: 'u-fo', role: 'franchise_owner' }),
    ).rejects.toMatchObject(code('TEAM_NO_MEMBERSHIP'));
  });
});

describe('BE-TEAM-27: member changes audit before and after', () => {
  it('UPDATE_MEMBER records the changed fields with old and new values', async () => {
    const { service, audit } = makeService([row('bu-s', 'u-s', 'staff')]);

    await service.update('b-1', 'bu-s', { status: 'suspended' }, MANAGER);

    const call = audit.create.mock.calls.find(
      (c: unknown[]) => c[2] === 'UPDATE_MEMBER',
    );
    expect(call?.[5]).toEqual({
      before: { status: 'active' },
      after: { status: 'suspended' },
    });
  });
});

describe('BE-TEAM-29 / D8: staff see colleagues without email or permissions', () => {
  const member = row('bu-x', 'u-x', 'manager');

  it('staff and accountants get name, photo, role and status only', () => {
    const { service } = makeService([]);
    for (const role of ['staff', 'accountant']) {
      const view = service.present(member, { userId: 'u-me', role });
      expect(view.user.email).toBeUndefined();
      expect(view.permissions).toBeUndefined();
      expect(view).toMatchObject({ role: 'manager', status: 'active' });
    }
  });

  it('their own row is complete', () => {
    const { service } = makeService([]);
    const view = service.present(member, { userId: 'u-x', role: 'staff' });
    expect(view.user.email).toBe('u-x@x.test');
  });

  it('managers and owners see emails and permissions', () => {
    const { service } = makeService([]);
    const view = service.present(member, { userId: 'u-me', role: 'manager' });
    expect(view.user.email).toBe('u-x@x.test');
    expect(view.permissions).toBeDefined();
  });

  it('staff search matches names only; removed members are never listed', async () => {
    const { service, prisma } = makeService([]);
    await service.findAll('b-1', { q: 'priya', includeEmailSearch: false });
    const args = prisma.businessUser.findMany.mock.calls[0][0];
    expect(args.where.status).toEqual({ not: 'removed' });
    expect(args.where.user.OR).toEqual([
      { name: { contains: 'priya', mode: 'insensitive' } },
    ]);

    await service.findAll('b-1', { q: 'priya', includeEmailSearch: true });
    const args2 = prisma.businessUser.findMany.mock.calls[1][0];
    expect(args2.where.user.OR).toHaveLength(2);
  });
});

describe('Team stats come from the database (TEAM-FR-03)', () => {
  it('counts by status and role, plus pending invitations and on duty', async () => {
    const { service, prisma } = makeService([]);
    prisma.businessUser.groupBy.mockResolvedValue([
      { status: 'active', role: 'staff', _count: { _all: 4 } },
      { status: 'suspended', role: 'staff', _count: { _all: 1 } },
      { status: 'active', role: 'manager', _count: { _all: 2 } },
    ]);
    prisma.teamInvitation.count.mockResolvedValue(2);
    prisma.staffShift.count.mockResolvedValue(3);

    await expect(service.getTeamStats('b-1')).resolves.toEqual({
      total: 7,
      active: 6,
      suspended: 1,
      byRole: { staff: 5, manager: 2 },
      pendingInvitations: 2,
      onDuty: 3,
    });
    expect(prisma.businessUser.groupBy.mock.calls[0][0].where).toEqual({
      restaurantId: 'b-1',
      status: { not: 'removed' },
    });
  });
});

describe('Request DTO hygiene (BE-TEAM-08, -16)', () => {
  it('normalises the invite email', () => {
    const dto = plainToInstance(InviteTeamMemberDto, {
      email: '  Priya@Example.COM ',
      role: 'staff',
    });
    expect(dto.email).toBe('priya@example.com');
  });

  it('caps the suspend reason and clock notes at 500', async () => {
    const long = 'x'.repeat(501);
    expect(
      await validate(plainToInstance(SuspendMemberDto, { reason: long })),
    ).not.toEqual([]);
    expect(
      await validate(plainToInstance(ClockOutDto, { notes: long })),
    ).not.toEqual([]);
    expect(
      await validate(plainToInstance(ClockOutDto, { notes: 'ok' })),
    ).toEqual([]);
  });

  it('refuses an empty custom permission list at invite', async () => {
    const errors = await validate(
      plainToInstance(InviteTeamMemberDto, {
        email: 'a@b.co',
        role: 'staff',
        customPermissions: [],
      }),
    );
    expect(errors.map((e) => e.property)).toContain('customPermissions');
  });
});
