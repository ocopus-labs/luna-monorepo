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
jest.mock('src/modules/mail/mail.service', () => ({ MailService: class {} }));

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
 * `/users/users/:userId/ban|unban` routes.
 */

const makeService = (
  user: Record<string, unknown> | null = {
    id: 'u-1',
    email: 'u@x.test',
    role: 'user',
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
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn().mockResolvedValue({}),
    },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
    businessUser: {
      findMany: jest.fn().mockResolvedValue([{ restaurantId: 'b-1' }]),
      updateMany: jest.fn(),
    },
    franchiseUser: { findMany: jest.fn().mockResolvedValue([]) },
    restaurant: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const service = new AdminService(
    prisma as never,
    audit as never,
    {} as never,
    { emit: jest.fn() } as never,
    cacheManager as never,
  );
  return { service, prisma, audit, store };
};

describe('AdminService.adminBanUser (H1)', () => {
  it('sets banned with reason and expiry, revokes sessions, drops cached access, audits', async () => {
    const { service, prisma, audit, store } = makeService();
    store.set(accessCacheKeys.membership('u-1', 'b-1'), { role: 'manager' });

    const before = Date.now();
    const result = await service.adminBanUser('u-1', 'admin-1', {
      reason: 'fraud',
      expiresIn: 3600,
    });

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
    expect(store.has(accessCacheKeys.membership('u-1', 'b-1'))).toBe(false);
    expect(audit.create).toHaveBeenCalledWith(
      'b-1',
      'admin-1',
      'admin.ban_user',
      'user',
      'u-1',
      expect.any(Object),
      undefined,
    );
  });

  it('a ban without expiresIn is permanent', async () => {
    const { service, prisma } = makeService();
    await service.adminBanUser('u-1', 'admin-1', {});
    const [[update]] = prisma.user.update.mock.calls as [
      [{ data: { banExpires: Date | null } }],
    ];
    expect(update.data.banExpires).toBeNull();
  });

  it('refuses to ban a super admin', async () => {
    const { service, prisma } = makeService({
      id: 'u-1',
      email: 'a@x.test',
      role: 'super_admin',
    });

    await expect(service.adminBanUser('u-1', 'admin-1', {})).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe('AdminService.adminUnbanUser (H1)', () => {
  it('clears the ban and never touches membership status', async () => {
    const { service, prisma } = makeService();

    await service.adminUnbanUser('u-1', 'admin-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { banned: false, banReason: null, banExpires: null },
    });
    expect(prisma.businessUser.updateMany).not.toHaveBeenCalled();
  });
});

describe('AdminService.bulkUserAction (L6)', () => {
  it('bulk ban revokes sessions and invalidates each user', async () => {
    const { service, prisma, store } = makeService();
    store.set(accessCacheKeys.userBusinesses('u-1'), []);

    const result = await service.bulkUserAction(
      { ids: ['u-1'], action: BulkUserAction.BAN, reason: 'spam' },
      { adminId: 'admin-1' },
    );

    expect(result).toEqual({ processed: 1, failed: 0 });
    expect(prisma.session.deleteMany).toHaveBeenCalled();
    expect(store.has(accessCacheKeys.userBusinesses('u-1'))).toBe(false);
  });
});

describe('ownership transfer resets permission lists (M2)', () => {
  it('the new owner and the demoted owner both get permissions: []', async () => {
    const { service, prisma } = makeService({ id: 'u-new', email: 'n@x.test' });
    const tx = {
      restaurant: { update: jest.fn() },
      businessUser: { upsert: jest.fn(), updateMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    Object.assign(prisma, {
      restaurant: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'b-1', ownerId: 'u-old', slug: 'acme' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    });

    await service.adminTransferOwnership('b-1', 'u-new', 'admin-1');

    const [[upsert]] = tx.businessUser.upsert.mock.calls as [
      [{ update: { permissions: string[] } }],
    ];
    expect(upsert.update.permissions).toEqual([]);
    const [[demote]] = tx.businessUser.updateMany.mock.calls as [
      [{ data: { role: string; permissions: string[] } }],
    ];
    expect(demote.data).toEqual({ role: 'manager', permissions: [] });
  });

  it('owners always hold their full role, whatever the stored list says', () => {
    expect(
      getEffectivePermissions(USER_ROLES.RESTAURANT_OWNER, ['operations:read']),
    ).toEqual(getRolePermissions(USER_ROLES.RESTAURANT_OWNER));
  });
});
