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
jest.mock('src/modules/subscription', () => ({
  SubscriptionService: class {},
  BillingWebhookService: class {},
}));

import { ForbiddenException } from '@nestjs/common';
import { AdminService } from './admin.service';
import { BulkUserAction } from './dto/bulk-user-action.dto';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';
import {
  USER_ROLES,
  getEffectivePermissions,
  getRolePermissions,
} from 'src/lib/auth/roles.constants';

/**
 * H1 / L6: platform ban and unban, which replace the removed legacy
 * `/users/users/:userId/ban|unban` routes. Each writes one platform audit
 * row in its own transaction (BE-PA-01).
 */

const CTX = { adminId: 'admin-1', ipAddress: '10.0.0.1', userAgent: 'jest' };

const makeService = (
  user: Record<string, unknown> | null = {
    id: 'u-1',
    role: 'user',
    banned: false,
  },
) => {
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
    user: {
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn().mockResolvedValue({}),
    },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
    pushSubscription: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
    businessUser: {
      findMany: jest.fn().mockResolvedValue([{ businessId: 'b-1' }]),
      updateMany: jest.fn(),
    },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    business: { findMany: jest.fn().mockResolvedValue([]) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  // Interactive transactions run against the same mock (tx === prisma).
  prisma.$transaction = jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
    fn(prisma),
  );
  const subscriptions = { handleOwnershipTransfer: jest.fn() };
  const service = new AdminService(
    prisma as never,
    cacheManager as never,
    {} as never,
    subscriptions as never,
    {} as never,
    { notifyNewOwner: jest.fn().mockResolvedValue(undefined) } as never,
    {} as never,
    {} as never,
  );
  return { service, prisma, store, subscriptions };
};

describe('AdminService.adminBanUser (H1)', () => {
  it('sets banned with reason and expiry, revokes sessions, drops cached access, audits', async () => {
    const { service, prisma, store } = makeService();
    store.set(accessCacheKeys.membership('u-1', 'b-1'), { role: 'manager' });

    const before = Date.now();
    const result = await service.adminBanUser(
      'u-1',
      { reason: 'fraud', expiresIn: 3600 },
      CTX,
    );

    const [[update]] = prisma.user.update.mock.calls as [
      [{ data: { banned: boolean; banReason: string; banExpires: Date } }],
    ];
    expect(update.data.banned).toBe(true);
    expect(update.data.banReason).toBe('fraud');
    expect(update.data.banExpires.getTime()).toBeGreaterThanOrEqual(
      before + 3_600_000,
    );
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    expect(result.sessionsRevoked).toBe(3);
    // Push (NAT-02 review H1): the banned user's devices stop getting alerts.
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    expect(store.has(accessCacheKeys.membership('u-1', 'b-1'))).toBe(false);
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'admin.user.ban',
        targetType: 'user',
        targetId: 'u-1',
        reason: 'fraud',
        ip: '10.0.0.1',
      }),
    });
  });

  it('a ban without expiresIn is permanent', async () => {
    const { service, prisma } = makeService();
    await service.adminBanUser('u-1', {}, CTX);
    const [[update]] = prisma.user.update.mock.calls as [
      [{ data: { banExpires: Date | null } }],
    ];
    expect(update.data.banExpires).toBeNull();
  });

  it('refuses to ban a super admin', async () => {
    const { service, prisma } = makeService({
      id: 'u-1',
      role: 'super_admin',
    });

    await expect(service.adminBanUser('u-1', {}, CTX)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.platformAuditLog.create).not.toHaveBeenCalled();
  });
});

describe('AdminService.adminUnbanUser (H1)', () => {
  it('clears the ban, never touches membership status, audits', async () => {
    const { service, prisma } = makeService();

    await service.adminUnbanUser('u-1', CTX);

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { banned: false, banReason: null, banExpires: null },
    });
    expect(prisma.businessUser.updateMany).not.toHaveBeenCalled();
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'admin.user.unban' }),
    });
  });
});

describe('AdminService.bulkUserAction (L6)', () => {
  it('bulk ban revokes sessions and invalidates each user', async () => {
    const { service, prisma, store } = makeService();
    store.set(accessCacheKeys.userBusinesses('u-1'), []);

    const result = await service.bulkUserAction(
      { ids: ['u-1'], action: BulkUserAction.BAN, reason: 'spam' },
      CTX,
    );

    expect(result).toEqual({ processed: 1, failed: 0, failures: [] });
    expect(prisma.session.deleteMany).toHaveBeenCalled();
    expect(store.has(accessCacheKeys.userBusinesses('u-1'))).toBe(false);
  });
});

describe('ownership transfer resets permission lists (M2)', () => {
  it('the new owner and the demoted owner both get permissions: []', async () => {
    const { service, prisma, subscriptions } = makeService({
      id: 'u-new',
      banned: false,
    });
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      business: {
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      franchiseInvite: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      businessUser: { upsert: jest.fn(), updateMany: jest.fn() },
      auditLog: { create: jest.fn() },
      platformAuditLog: { create: jest.fn() },
    };
    Object.assign(prisma, {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'b-1', ownerId: 'u-old', slug: 'acme' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      subscription: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    });

    await service.adminTransferOwnership(
      'b-1',
      'u-new',
      CTX,
      'Owner sold the cafe',
    );

    const [[upsert]] = tx.businessUser.upsert.mock.calls as [
      [{ update: { permissions: string[] } }],
    ];
    expect(upsert.update.permissions).toEqual([]);
    const [[demote]] = tx.businessUser.updateMany.mock.calls as [
      [{ data: { role: string; permissions: string[] } }],
    ];
    expect(demote.data).toEqual({
      role: 'manager',
      permissions: [],
      // OFF-07: offline replay reads when the role changed.
      roleChangedAt: expect.any(Date),
      previousRole: 'restaurant_owner',
    });
    expect(tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.business.transfer_ownership',
        businessId: 'b-1',
      }),
    });
    // Billing follows the business after commit (§3.6).
    expect(subscriptions.handleOwnershipTransfer).toHaveBeenCalledWith(
      'b-1',
      'u-new',
    );
  });

  it('refuses a banned new owner', async () => {
    const { service, prisma } = makeService({ id: 'u-new', banned: true });
    Object.assign(prisma, {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'b-1', ownerId: 'u-old' }),
      },
    });
    await expect(
      service.adminTransferOwnership(
        'b-1',
        'u-new',
        CTX,
        'Owner sold the cafe',
      ),
    ).rejects.toMatchObject({ response: { code: 'NEW_OWNER_INVALID' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('owners always hold their full role, whatever the stored list says', () => {
    expect(
      getEffectivePermissions(USER_ROLES.RESTAURANT_OWNER, ['operations:read']),
    ).toEqual(getRolePermissions(USER_ROLES.RESTAURANT_OWNER));
  });
});
