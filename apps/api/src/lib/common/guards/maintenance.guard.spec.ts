import { ServiceUnavailableException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { MaintenanceService } from 'src/modules/maintenance/maintenance.service';
import {
  MaintenanceGuard,
  isMaintenanceExempt,
  maintenanceSocketMiddleware,
} from './maintenance.guard';

/**
 * Maintenance mode (platform-admin brief §10, D17, BE-PA-32): super admins
 * pass by role on every route, support sessions don't, the state is read
 * through a 5 s shared cache, and the 503 carries the message and end.
 */

function ctx(url: string, headers: Record<string, string> = {}) {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({ url, headers }) }),
  } as unknown as ExecutionContext;
}

type Rows = Array<{ key: string; value: string }>;

function settings(on: boolean, message = '', until = '', startsAt = ''): Rows {
  return [
    { key: 'platform.maintenance_mode', value: on ? 'true' : 'false' },
    { key: 'platform.maintenance_message', value: message },
    { key: 'platform.maintenance_until', value: until },
    { key: 'platform.maintenance_starts_at', value: startsAt },
  ];
}

function memoryCache() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
  };
}

function service(rows: Rows | (() => Rows), cache = memoryCache()) {
  const findMany = jest.fn(async () =>
    typeof rows === 'function' ? rows() : rows,
  );
  const prisma = { platformSetting: { findMany } } as unknown as PrismaService;
  return {
    svc: new MaintenanceService(prisma, cache as never),
    findMany,
    cache,
  };
}

function authAs(
  user: { role: string } | null,
  impersonatedBy: string | null = null,
) {
  return {
    api: {
      getSession: jest.fn(async () =>
        user ? { user, session: { impersonatedBy } } : null,
      ),
    },
  } as never;
}

describe('isMaintenanceExempt', () => {
  it.each([
    '/api/auth/sign-in/email',
    '/api/v1/admin/settings',
    '/api/v1/admin',
    '/api/v1/maintenance',
    '/webhook/razorpay/biz-1',
    '/webhook/dodo',
    '/health',
    '/health/live',
    '/health/ready?full=1',
  ])('lets %s through', (url) => {
    expect(isMaintenanceExempt(url)).toBe(true);
  });

  it.each([
    '/api/v1/business/biz-1/orders',
    '/api/admin/settings',
    '/api/v1/administrator',
    '/api/v1/maintenancex',
    '/healthy',
    '/ping',
    '/api/customer-auth/me',
  ])('blocks %s', (url) => {
    expect(isMaintenanceExempt(url)).toBe(false);
  });
});

describe('MaintenanceGuard', () => {
  it('503 MAINTENANCE with the message and expected end for a normal user', async () => {
    const until = '2026-10-11T06:30:00.000Z';
    const { svc } = service(settings(true, 'Upgrading the database', until));
    const guard = new MaintenanceGuard(svc, authAs({ role: 'user' }));
    const err = await guard
      .canActivate(ctx('/api/v1/business/biz-1/orders'))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.getResponse()).toEqual({
      code: 'MAINTENANCE',
      message: 'Upgrading the database',
      details: { maintenance: true, until },
    });
  });

  it('anonymous callers are refused too', async () => {
    const { svc } = service(settings(true));
    const guard = new MaintenanceGuard(svc, authAs(null));
    await expect(
      guard.canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('a super admin passes on every route, not just /admin (bypass by role)', async () => {
    const { svc } = service(settings(true));
    const guard = new MaintenanceGuard(svc, authAs({ role: 'super_admin' }));
    await expect(
      guard.canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).resolves.toBe(true);
  });

  it('a support (impersonation) session never passes, even an admin’s', async () => {
    const { svc } = service(settings(true));
    // The impersonated session's user is the target; even if a role of
    // super_admin were read, impersonatedBy refuses the bypass.
    const guard = new MaintenanceGuard(
      svc,
      authAs({ role: 'super_admin' }, 'admin-1'),
    );
    await expect(
      guard.canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('keeps the admin API, status, webhooks and probes reachable', async () => {
    const { svc } = service(settings(true));
    const guard = new MaintenanceGuard(svc, authAs(null));
    for (const url of [
      '/api/v1/admin/maintenance',
      '/api/v1/maintenance',
      '/webhook/dodo',
      '/health/live',
    ]) {
      await expect(guard.canActivate(ctx(url))).resolves.toBe(true);
    }
  });

  it('lets everything through when maintenance is off, without a session lookup', async () => {
    const { svc } = service(settings(false));
    const auth = authAs({ role: 'user' });
    const guard = new MaintenanceGuard(svc, auth);
    await expect(
      guard.canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).resolves.toBe(true);
    expect(
      (auth as { api: { getSession: jest.Mock } }).api.getSession,
    ).not.toHaveBeenCalled();
  });

  it('a database error reads as off (fail-open) instead of 503ing everything', async () => {
    const prisma = {
      platformSetting: {
        findMany: jest.fn().mockRejectedValue(new Error('db')),
      },
    } as unknown as PrismaService;
    const guard = new MaintenanceGuard(
      new MaintenanceService(prisma, memoryCache() as never),
      authAs(null),
    );
    await expect(
      guard.canActivate(ctx('/api/v1/business/biz-1/orders')),
    ).resolves.toBe(true);
  });
});

describe('MaintenanceService cache', () => {
  it('reads through the shared cache with a 5 s TTL and invalidates on write', async () => {
    let on = false;
    const cache = memoryCache();
    const { svc, findMany } = service(() => settings(on), cache);

    expect((await svc.getState(0)).on).toBe(false);
    expect(cache.set).toHaveBeenCalledWith(
      'platform:maintenance:v1',
      expect.objectContaining({ on: false }),
      5000,
    );
    // Another instance turns it on: within the TTL this one still reads the
    // shared entry (no DB hit), after a delete it reads the DB again.
    on = true;
    expect((await svc.getState(2000)).on).toBe(false);
    expect(findMany).toHaveBeenCalledTimes(1);
    cache.store.clear();
    expect((await svc.getState(4000)).on).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('a second instance sees the shared entry the first one wrote', async () => {
    const cache = memoryCache();
    const a = service(settings(true, 'Back soon'), cache);
    await a.svc.getState(0);
    const b = service(settings(false), cache);
    const state = await b.svc.getState(0);
    expect(state).toEqual({
      on: true,
      message: 'Back soon',
      until: null,
      startsAt: null,
    });
    expect(b.findMany).not.toHaveBeenCalled();
  });

  it('reads the planned start (BE-PUB-11) and ignores an unparseable one', async () => {
    const at = '2026-10-11T20:30:00.000Z';
    const { svc } = service(settings(false, '', '', at));
    expect((await svc.getState(0)).startsAt).toEqual(new Date(at));
    const bad = service(settings(false, '', '', 'tonight'));
    expect((await bad.svc.getState(0)).startsAt).toBeNull();
  });

  it('carries the planned start through the shared cache, and tolerates an older entry without it', async () => {
    const at = '2026-10-11T20:30:00.000Z';
    const cache = memoryCache();
    await service(settings(false, '', '', at), cache).svc.getState(0);
    const b = service(settings(false), cache);
    expect((await b.svc.getState(0)).startsAt).toEqual(new Date(at));
    // An entry an instance without BE-PUB-11 wrote has no startsAt key.
    const old = memoryCache();
    old.store.set('platform:maintenance:v1', {
      on: false,
      message: null,
      until: null,
    });
    const c = service(settings(false), old);
    expect((await c.svc.getState(0)).startsAt).toBeNull();
  });

  it('refuses a planned start that is not before the expected end', async () => {
    const prisma = { $transaction: jest.fn() } as unknown as PrismaService;
    const svc = new MaintenanceService(prisma, memoryCache() as never);
    const at = new Date('2026-10-11T20:30:00.000Z');
    await expect(
      svc.setState(
        { on: false, message: null, until: at, startsAt: at },
        { adminId: 'admin-1' },
      ),
    ).rejects.toThrow('The expected end must be after the planned start.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('setState writes the four settings and a platform audit row in one transaction', async () => {
    const tx = {
      platformSetting: {
        findMany: jest.fn().mockResolvedValue(settings(false)),
        upsert: jest.fn().mockResolvedValue({}),
      },
      platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const cache = memoryCache();
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      platformSetting: {
        findMany: jest.fn().mockResolvedValue(settings(true, 'Upgrade')),
      },
    } as unknown as PrismaService;
    const svc = new MaintenanceService(prisma, cache as never);
    const until = new Date('2026-10-11T06:30:00.000Z');
    const startsAt = new Date('2026-10-11T06:00:00.000Z');
    const state = await svc.setState(
      { on: true, message: '  Upgrade  ', until, startsAt },
      { adminId: 'admin-1', ipAddress: '10.0.0.1' },
    );
    expect(tx.platformSetting.upsert).toHaveBeenCalledTimes(4);
    expect(tx.platformSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'platform.maintenance_starts_at' },
        update: { value: startsAt.toISOString(), updatedBy: 'admin-1' },
      }),
    );
    expect(tx.platformSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: 'platform.maintenance_message' },
        update: { value: 'Upgrade', updatedBy: 'admin-1' },
      }),
    );
    expect(tx.platformAuditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'admin-1',
        action: 'admin.maintenance.on',
        before: { on: false },
        after: {
          on: true,
          hasMessage: true,
          until: until.toISOString(),
          startsAt: startsAt.toISOString(),
        },
      }),
    });
    expect(cache.del).toHaveBeenCalledWith('platform:maintenance:v1');
    expect(state.on).toBe(true);
  });
});

describe('maintenanceSocketMiddleware', () => {
  const run = (
    on: boolean,
    role: string | null,
    impersonatedBy: string | null = null,
  ) =>
    new Promise<Error | undefined>((resolve) => {
      const state = {
        getState: jest.fn().mockResolvedValue({
          on,
          message: 'Back at 2',
          until: null,
          startsAt: null,
        }),
      };
      maintenanceSocketMiddleware(
        state,
        (authAs(role ? { role } : null, impersonatedBy) as { api: never }).api,
      )({ handshake: { headers: {} } }, resolve);
    });

  it('refuses non-admin sockets at the handshake with the MAINTENANCE payload', async () => {
    const err = (await run(true, 'user')) as Error & { data?: unknown };
    expect(err?.message).toBe('MAINTENANCE');
    expect(err.data).toEqual({
      code: 'MAINTENANCE',
      message: 'Back at 2',
      details: { maintenance: true, until: null },
    });
    expect(await run(true, null)).toBeInstanceOf(Error);
    expect(await run(true, 'super_admin', 'u-admin')).toBeInstanceOf(Error);
  });

  it('lets a super admin (own session) and everyone when off through', async () => {
    expect(await run(true, 'super_admin')).toBeUndefined();
    expect(await run(false, 'user')).toBeUndefined();
  });
});
