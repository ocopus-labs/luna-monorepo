/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- Prisma call args read back from jest mocks */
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
  BillingReconcileService: class {},
}));

import { BadRequestException } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminMetricsService } from './admin-metrics.service';
import { AnnouncementService } from 'src/modules/announcement/announcement.service';

/**
 * Admin lists on the server (admin-tables brief): newest first by default,
 * allowlisted sort with an id tie-breaker, an `asOf` ceiling that keeps
 * offset pages stable, IST date ranges, and filters as Prisma parameters.
 */

const ASOF = '2026-10-11T06:00:00.000Z';

function service(root: Record<string, any>) {
  const prisma: Record<string, any> = {
    restaurant: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    ...root,
  };
  const svc = new AdminService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { svc, prisma };
}

const firstCall = (fn: jest.Mock) => fn.mock.calls[0][0];

describe('businesses (pa02)', () => {
  it('defaults to newest first with an id tie-breaker and a snapshot ceiling', async () => {
    const { svc, prisma } = service({});
    const result = await svc.listAllBusinesses({});
    const q = firstCall(prisma.restaurant.findMany);
    expect(q.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(q.where.AND[1].createdAt.lte).toBeInstanceOf(Date);
    expect(result.asOf).toBeInstanceOf(Date);
    // The count runs over the same filter, so the total matches the pages.
    expect(firstCall(prisma.restaurant.count).where).toEqual(q.where);
  });

  it('pins page 2 to the snapshot it was given', async () => {
    const { svc, prisma } = service({});
    const result = await svc.listAllBusinesses({
      page: 2,
      limit: 25,
      asOf: ASOF,
    });
    const q = firstCall(prisma.restaurant.findMany);
    expect(q.skip).toBe(25);
    expect(q.take).toBe(25);
    expect(q.where.AND[1].createdAt.lte.toISOString()).toBe(ASOF);
    expect(result.asOf.toISOString()).toBe(ASOF);
  });

  it('sorts by an allowlisted column and refuses others', async () => {
    const { svc, prisma } = service({});
    await svc.listAllBusinesses({ sortBy: 'name', sortOrder: 'asc' });
    expect(firstCall(prisma.restaurant.findMany).orderBy).toEqual([
      { name: 'asc' },
      { id: 'asc' },
    ]);
    await expect(
      svc.listAllBusinesses({ sortBy: 'ownerId' as never }),
    ).rejects.toThrow(BadRequestException);
  });

  it('applies the IST created range, facets and search as parameters', async () => {
    const { svc, prisma } = service({});
    await svc.listAllBusinesses({
      from: '2026-10-01',
      to: '2026-10-11',
      status: 'active',
      type: 'cafe',
      plan: 'pro',
      billingStatus: 'trialing',
      search: 'bandra',
    });
    const where = firstCall(prisma.restaurant.findMany).where.AND[0];
    expect(where.createdAt.gte.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(where.createdAt.lt.toISOString()).toBe('2026-10-11T18:30:00.000Z');
    expect(where.status).toBe('active');
    expect(where.type).toBe('cafe');
    expect(where.subscriptions).toEqual({
      some: { status: 'trialing', plan: { slug: 'pro' } },
    });
    expect(where.OR).toEqual([
      { name: { contains: 'bandra', mode: 'insensitive' } },
      { slug: { contains: 'bandra', mode: 'insensitive' } },
      { owner: { email: { contains: 'bandra', mode: 'insensitive' } } },
    ]);
  });

  it('a search that looks like an id also matches the id exactly', async () => {
    const { svc, prisma } = service({});
    await svc.listAllBusinesses({
      search: '0b5c3d1e-1111-4a2b-9c3d-123456789abc',
    });
    const where = firstCall(prisma.restaurant.findMany).where.AND[0];
    expect(where.OR).toContainEqual({
      id: '0b5c3d1e-1111-4a2b-9c3d-123456789abc',
    });
  });
});

describe('users (pa04)', () => {
  function users() {
    return service({
      user: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    });
  }

  it('newest first with an id tie-breaker; name sorts blanks last', async () => {
    const t = users();
    await t.svc.listAllUsers({});
    expect(firstCall(t.prisma.user.findMany).orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
    const u = users();
    await u.svc.listAllUsers({ sortBy: 'name', sortOrder: 'asc' });
    expect(firstCall(u.prisma.user.findMany).orderBy[0]).toEqual({
      name: { sort: 'asc', nulls: 'last' },
    });
  });

  it('"not banned" and "no 2FA" include rows where the column is unset', async () => {
    const t = users();
    await t.svc.listAllUsers({
      banned: 'false',
      twoFactor: 'false',
      role: 'user',
    });
    const and = firstCall(t.prisma.user.findMany).where.AND[0].AND;
    expect(and).toContainEqual({ OR: [{ banned: false }, { banned: null }] });
    expect(and).toContainEqual({
      OR: [{ twoFactorEnabled: false }, { twoFactorEnabled: null }],
    });
    expect(and).toContainEqual({
      OR: [{ role: { not: 'super_admin' } }, { role: null }],
    });
  });

  it('filters by verified email and signup days in IST', async () => {
    const t = users();
    await t.svc.listAllUsers({
      emailVerified: 'true',
      from: '2026-10-11',
      to: '2026-10-11',
    });
    const and = firstCall(t.prisma.user.findMany).where.AND[0].AND;
    expect(and).toContainEqual({ emailVerified: true });
    const created = and.find((c: any) => c.createdAt).createdAt;
    expect(created.gte.toISOString()).toBe('2026-10-10T18:30:00.000Z');
    expect(created.lt.toISOString()).toBe('2026-10-11T18:30:00.000Z');
  });
});

describe('subscriptions (pa06)', () => {
  it('sorts by renewal date with blanks last; search covers ids', async () => {
    const t = service({
      subscription: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    });
    await t.svc.getAllSubscriptions({
      sortBy: 'currentPeriodEnd',
      sortOrder: 'asc',
      source: 'dodo',
      search: 'sub_0123456789',
    });
    const q = firstCall(t.prisma.subscription.findMany);
    expect(q.orderBy).toEqual([
      { currentPeriodEnd: { sort: 'asc', nulls: 'last' } },
      { id: 'asc' },
    ]);
    expect(q.where.AND[0].source).toBe('dodo');
    expect(q.where.AND[0].OR).toContainEqual({
      dodoSubscriptionId: 'sub_0123456789',
    });
  });
});

describe('webhooks (pa13)', () => {
  it('filters server-side and matches an event id exactly', async () => {
    const t = service({
      webhookEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    });
    const result = await t.svc.getWebhookEvents({
      provider: 'dodo',
      status: 'failed',
      eventType: 'subscription.',
      search: 'evt_123',
      from: '2026-10-11',
    });
    const q = firstCall(t.prisma.webhookEvent.findMany);
    expect(q.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(q.take).toBe(50);
    const where = q.where.AND[0];
    expect(where).toMatchObject({
      provider: 'dodo',
      status: 'failed',
      eventType: { contains: 'subscription.', mode: 'insensitive' },
      OR: [
        { eventId: 'evt_123' },
        { id: 'evt_123' },
        { dodoSubscriptionId: 'evt_123' },
      ],
    });
    expect(where.createdAt.gte.toISOString()).toBe('2026-10-10T18:30:00.000Z');
    expect(result.needsAttention).toBe(0);
  });
});

describe('platform audit (pa15)', () => {
  it('pages on (createdAt, id) with a total over the whole filter', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({
      id: `a${i}`,
      createdAt: new Date(),
      actorUserId: null,
      restaurantId: null,
      action: 'admin.billing.comp',
      targetType: 'subscription',
      targetId: 's1',
      reason: null,
      before: null,
      after: null,
      impersonationSessionId: null,
      ip: null,
    }));
    const t = service({
      platformAuditLog: {
        findMany: jest.fn().mockResolvedValue(rows),
        count: jest.fn().mockResolvedValue(7),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    });
    const page = await t.svc.listPlatformAudit({
      limit: 2,
      cursor: 'a-prev',
      sortOrder: 'asc',
      from: '2026-10-01',
    });
    const q = firstCall(t.prisma.platformAuditLog.findMany);
    expect(q.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
    expect(q.cursor).toEqual({ id: 'a-prev' });
    expect(q.skip).toBe(1);
    expect(q.take).toBe(3);
    expect(q.where.createdAt.gte.toISOString()).toBe(
      '2026-09-30T18:30:00.000Z',
    );
    expect(page.data).toHaveLength(2);
    expect(page.nextCursor).toBe('a1');
    expect(page.total).toBe(7);
  });

  it('hides admin reads unless asked', async () => {
    const t = service({
      platformAuditLog: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    });
    await t.svc.listPlatformAudit({});
    expect(firstCall(t.prisma.platformAuditLog.findMany).where).toEqual({
      NOT: { action: { startsWith: 'admin.read.' } },
    });
  });
});

describe('business tabs (pa03)', () => {
  it('orders: newest first, id tie-breaker, scoped to the business, snapshot', async () => {
    const t = service({
      order: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    });
    await t.svc.adminGetBusinessOrders(
      'biz-1',
      { adminId: 'admin-1' },
      { page: 2, asOf: ASOF, status: 'completed' },
    );
    const q = firstCall(t.prisma.order.findMany);
    expect(q.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(q.where).toMatchObject({
      restaurantId: 'biz-1',
      deletedAt: null,
      status: 'completed',
    });
    expect(q.where.createdAt.lte.toISOString()).toBe(ASOF);
    expect(q.skip).toBe(20);
  });
});

describe('billing drifts (reconcile findings)', () => {
  function metrics(root: Record<string, any>) {
    const prisma = {
      billingDrift: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      platformAuditLog: { findFirst: jest.fn().mockResolvedValue(null) },
      restaurant: { findMany: jest.fn().mockResolvedValue([{ id: 'b-1' }]) },
      ...root,
    };
    return {
      prisma,
      svc: new AdminMetricsService(prisma as never, {} as never),
    };
  }

  it('open findings: last seen first; field, IST days and name search', async () => {
    const t = metrics({});
    const res = await t.svc.drifts({
      field: 'plan',
      from: '2026-10-11',
      search: 'Bandra',
    });
    const q = firstCall(t.prisma.billingDrift.findMany);
    expect(q.orderBy).toEqual([{ lastSeenAt: 'desc' }, { id: 'desc' }]);
    expect(q.where.AND).toContainEqual({ resolvedAt: null });
    expect(q.where.AND).toContainEqual({ field: 'plan' });
    expect(q.where.AND).toContainEqual({
      OR: [{ dodoSubscriptionId: 'Bandra' }, { restaurantId: { in: ['b-1'] } }],
    });
    expect(res).toMatchObject({ total: 0, page: 1, totalPages: 0 });
  });

  it('resolved findings sort by when they were resolved', async () => {
    const t = metrics({});
    await t.svc.drifts({ status: 'resolved' });
    const q = firstCall(t.prisma.billingDrift.findMany);
    expect(q.orderBy[0]).toEqual({
      resolvedAt: { sort: 'desc', nulls: 'last' },
    });
    expect(q.where.AND).toContainEqual({ resolvedAt: { not: null } });
  });
});

describe('announcements (pa16)', () => {
  const now = new Date('2026-10-11T06:00:00Z');

  it('newest first; state filters mean what the console says', async () => {
    const prisma = {
      announcement: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const svc = new AnnouncementService(prisma as never);
    await svc.getAll({ type: 'critical', state: 'live', search: 'GST' });
    const q = firstCall(prisma.announcement.findMany);
    expect(q.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(q.where.AND).toContainEqual({ type: 'critical' });
    expect(q.where.AND).toContainEqual({
      title: { contains: 'GST', mode: 'insensitive' },
    });

    expect(AnnouncementService.stateWhere('off', now)).toEqual({
      isActive: false,
    });
    expect(AnnouncementService.stateWhere('expired', now)).toEqual({
      expiresAt: { lte: now },
    });
    expect(AnnouncementService.stateWhere('scheduled', now)).toMatchObject({
      isActive: true,
      publishAt: { gt: now },
    });
    expect(AnnouncementService.stateWhere('live', now)).toMatchObject({
      isActive: true,
    });
  });
});

describe('export audit rows (BE-PA-30)', () => {
  it('record that a search was used, never the search text', async () => {
    const t = service({});
    await t.svc.auditExport({ adminId: 'admin-1' }, 'users', {
      search: 'owner@example.com',
      role: 'user',
      from: '2026-10-01',
    });
    const { data } = firstCall(t.prisma.platformAuditLog.create);
    expect(data.after).toEqual({
      hasSearch: true,
      role: 'user',
      from: '2026-10-01',
    });
    expect(JSON.stringify(data)).not.toContain('owner@example.com');
  });
});
