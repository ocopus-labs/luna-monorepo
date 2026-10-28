import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { redactWebhookPayload } from './admin.service';
import {
  type Row,
  CTX,
  DAY,
  NOW,
  at,
  makeService,
  type H,
  argOf,
  dataOf,
  order,
  expectHttp,
  platformRow,
  quietLogs,
  livePlan,
  subscriptionRow,
  DAY_1,
} from './admin-characterization.harness-spec';

/** CH-4a characterisation (see admin-characterization.harness-spec.ts). */

quietLogs();

const exportFixtures = {
  business: (id: string) => ({
    id,
    name: 'Cafe',
    type: 'restaurant',
    status: 'active',
    createdAt: DAY_1,
    owner: { name: null, email: 'o@x.test' },
    _count: { orders: 3, businessUsers: 2 },
  }),
  user: (id: string) => ({
    id,
    name: null,
    email: 'a@x.test',
    role: null,
    emailVerified: true,
    banned: false,
    twoFactorEnabled: true,
    createdAt: DAY_1,
    _count: { ownedRestaurants: 1, businessUsers: 2 },
  }),
  subscription: (id: string) => subscriptionRow({ id }),
  audit: (id: string) => ({
    id,
    createdAt: DAY_1,
    action: 'order.create',
    resource: 'order',
    ipAddress: null,
    user: { email: 'a@x.test' },
    business: { name: 'Cafe' },
  }),
  platform: (id: string) => ({
    id,
    createdAt: DAY_1,
    actorUserId: 'u-1',
    action: 'admin.plan.create',
    targetType: 'plan',
    targetId: null,
    businessId: 'b-1',
    reason: null,
    before: { a: 1 },
    after: null,
    ip: null,
  }),
};

interface ExportCase {
  name: string;
  model: (h: H) => jest.Mock;
  row: (id: string) => Row;
  run: (
    h: H,
    cursor: string | null,
    take: number,
  ) => Promise<{ rows: unknown[]; next: string | null }>;
}

const EXPORTS: ExportCase[] = [
  {
    name: 'businesses',
    model: (h) => h.prisma.business.findMany,
    row: exportFixtures.business,
    run: (h, c, t) => h.svc.exportBusinessesBatch({}, c, t),
  },
  {
    name: 'users',
    model: (h) => h.prisma.user.findMany,
    row: exportFixtures.user,
    run: (h, c, t) => h.svc.exportUsersBatch({}, c, t),
  },
  {
    name: 'subscriptions',
    model: (h) => h.prisma.subscription.findMany,
    row: exportFixtures.subscription,
    run: (h, c, t) => h.svc.exportSubscriptionsBatch({}, c, t),
  },
  {
    name: 'audit logs',
    model: (h) => h.prisma.auditLog.findMany,
    row: exportFixtures.audit,
    run: (h, c, t) => h.svc.exportAuditLogsBatch({}, c, t),
  },
  {
    name: 'platform audit',
    model: (h) => h.prisma.platformAuditLog.findMany,
    row: exportFixtures.platform,
    run: (h, c, t) => h.svc.exportPlatformAuditBatch({}, c, t),
  },
];

async function runExport(c: ExportCase, cursor: string | null, take: number) {
  const h = makeService();
  c.model(h).mockResolvedValue([c.row('r-1'), c.row('r-2')]);
  const out = await c.run(h, cursor, take);
  return { h, out, args: argOf(c.model(h)) };
}

describe('batch exports: cursor paging', () => {
  it.each(EXPORTS)('$name without a cursor reads from the start', async (c) => {
    const { args } = await runExport(c, null, 2);
    expect(args).toMatchObject({ orderBy: { id: 'asc' }, take: 2 });
    expect(args).not.toHaveProperty('cursor');
    expect(args).not.toHaveProperty('skip');
  });

  it.each(EXPORTS)('$name with a cursor skips the cursor row', async (c) => {
    const { args } = await runExport(c, 'c-9', 2);
    expect(args).toMatchObject({ cursor: { id: 'c-9' }, skip: 1, take: 2 });
  });

  it.each(EXPORTS)('$name: next only after a full batch', async (c) => {
    expect((await runExport(c, null, 2)).out.next).toBe('r-2');
    expect((await runExport(c, null, 3)).out.next).toBeNull();
  });
});

describe('batch exports: rows', () => {
  it('businesses: owner fallback and live plan, else Free', async () => {
    const h = makeService();
    h.prisma.business.findMany.mockResolvedValue([
      exportFixtures.business('b-1'),
      {
        ...exportFixtures.business('b-2'),
        name: 'Bar',
        owner: null,
        status: 'suspended',
      },
    ]);
    h.prisma.subscription.findMany.mockResolvedValue([livePlan('b-1')]);
    const { rows } = await h.svc.exportBusinessesBatch({}, null, 10);
    expect(rows).toEqual([
      [
        'Cafe',
        'restaurant',
        'o@x.test',
        'Pro',
        'active',
        'active',
        '2026-10-01',
        3,
        2,
      ],
      ['Bar', 'restaurant', '', 'Free', '', 'suspended', '2026-10-01', 3, 2],
    ]);
  });

  it('users: defaults and Yes/No flags', async () => {
    const h = makeService();
    h.prisma.user.findMany.mockResolvedValue([exportFixtures.user('u-1')]);
    const { rows } = await h.svc.exportUsersBatch({}, null, 10);
    expect(rows).toEqual([
      ['', 'a@x.test', 'user', 'Yes', 'Yes', 'No', '2026-10-01', 1, 2],
    ]);
  });

  it('subscriptions: payer masked, MRR in rupees', async () => {
    const h = makeService();
    h.prisma.subscription.findMany.mockResolvedValue([
      exportFixtures.subscription('s-1'),
    ]);
    const { rows } = await h.svc.exportSubscriptionsBatch({}, null, 10);
    expect(rows).toEqual([
      [
        'Cafe',
        'p•••@example.test',
        'Pro',
        'active',
        'dodo',
        '499.00',
        '2026-11-15',
        'sub_dodo',
      ],
    ]);
  });

  it('audit logs: actor masked or System', async () => {
    const h = makeService();
    h.prisma.auditLog.findMany.mockResolvedValue([
      exportFixtures.audit('l-1'),
      {
        ...exportFixtures.audit('l-2'),
        user: null,
        business: null,
        ipAddress: '1.2.3.4',
      },
    ]);
    const { rows } = await h.svc.exportAuditLogsBatch({}, null, 10);
    expect(rows).toEqual([
      [
        '2026-10-01T10:00:00.000Z',
        'a•••@x.test',
        'order.create',
        'order',
        'Cafe',
        '',
      ],
      [
        '2026-10-01T10:00:00.000Z',
        'System',
        'order.create',
        'order',
        '',
        '1.2.3.4',
      ],
    ]);
  });

  it('platform audit: actor label, raw id fallback, System', async () => {
    const h = makeService();
    h.prisma.platformAuditLog.findMany.mockResolvedValue([
      exportFixtures.platform('pa-1'),
      {
        ...exportFixtures.platform('pa-2'),
        actorUserId: 'u-gone',
        businessId: 'b-gone',
        reason: 'why',
        before: null,
        after: { b: 2 },
        ip: '1.1.1.1',
        targetId: 't-1',
      },
      {
        ...exportFixtures.platform('pa-3'),
        actorUserId: null,
        businessId: null,
      },
    ]);
    h.prisma.user.findMany.mockResolvedValue([
      { id: 'u-1', name: null, email: 'a@x.test' },
    ]);
    h.prisma.business.findMany.mockResolvedValue([{ id: 'b-1', name: 'Cafe' }]);
    const { rows } = await h.svc.exportPlatformAuditBatch({}, null, 10);
    const iso = '2026-10-01T10:00:00.000Z';
    expect(rows).toEqual([
      [
        iso,
        'a•••@x.test',
        'admin.plan.create',
        'plan',
        '',
        'Cafe',
        '',
        '{"a":1}',
        '',
        '',
      ],
      [
        iso,
        'u-gone',
        'admin.plan.create',
        'plan',
        't-1',
        '',
        'why',
        '',
        '{"b":2}',
        '1.1.1.1',
      ],
      [
        iso,
        'System',
        'admin.plan.create',
        'plan',
        '',
        '',
        '',
        '{"a":1}',
        '',
        '',
      ],
    ]);
    expect(argOf(h.prisma.platformAuditLog.findMany).where).toEqual({
      NOT: { action: { startsWith: 'admin.read.' } },
    });
  });

  const START = new Date('2026-10-01T00:00:00.000Z');
  const END = new Date('2026-10-02T00:00:00.000Z');
  it.each([
    [
      'every filter',
      { startDate: START, endDate: END, businessId: 'b-1', action: 'x' },
      { action: 'x', businessId: 'b-1', createdAt: { gte: START, lt: END } },
    ],
    ['only a start', { startDate: START }, { createdAt: { gte: START } }],
    ['none', {}, {}],
  ])('audit log export where with %s', async (_label, filters, where) => {
    const h = makeService();
    await h.svc.exportAuditLogsBatch(filters, null, 10);
    expect(argOf(h.prisma.auditLog.findMany).where).toEqual(where);
  });
});

// ── 16. auditExport ──────────────────────────────────────────────────────

describe('auditExport', () => {
  it('records the filters, not the search text', async () => {
    const h = makeService();
    await h.svc.auditExport(CTX, 'businesses', {
      from: new Date('2026-10-01T00:00:00.000Z'),
      banned: false,
      limit: 5,
      search: 'ravi@example.test',
      status: 'a'.repeat(100),
      empty: '',
      nil: null,
      missing: undefined,
    });
    expect(h.prisma.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.export.businesses',
        targetType: 'platform_settings',
        targetId: 'businesses',
        after: {
          from: '2026-10-01T00:00:00.000Z',
          banned: false,
          limit: 5,
          hasSearch: true,
          status: 'a'.repeat(80),
        },
      }),
    );
  });
});

// ── 17. getAuditLogs ─────────────────────────────────────────────────────

describe('getAuditLogs', () => {
  it.each([
    [0, 1, 2],
    [500, 100, 200],
    [25, 25, 50],
  ])('limit %i → take %i, page 3 skips %i', async (limit, take, skip) => {
    const h = makeService();
    h.prisma.auditLog.count.mockResolvedValue(101);
    const result = await h.svc.getAuditLogs(3, limit);
    expect(argOf(h.prisma.auditLog.findMany)).toMatchObject({ take, skip });
    expect(result).toMatchObject({
      page: 3,
      limit: take,
      total: 101,
      totalPages: Math.ceil(101 / take),
    });
  });

  it('filters by user, resource, action and an inclusive date range', async () => {
    const h = makeService();
    const startDate = new Date('2026-10-01T00:00:00.000Z');
    const endDate = new Date('2026-10-02T00:00:00.000Z');
    await h.svc.getAuditLogs(1, 50, {
      userId: 'u-1',
      resource: 'order',
      action: 'order.create',
      startDate,
      endDate,
    });
    const where = {
      userId: 'u-1',
      resource: 'order',
      action: 'order.create',
      createdAt: { gte: startDate, lte: endDate },
    };
    expect(argOf(h.prisma.auditLog.findMany).where).toEqual(where);
    expect(h.prisma.auditLog.count).toHaveBeenCalledWith({ where });
  });

  it('adds the restaurantId / restaurant aliases', async () => {
    const h = makeService();
    const business = { id: 'b-1', name: 'Cafe', slug: 'cafe' };
    h.prisma.auditLog.findMany.mockResolvedValue([
      { id: 'l-1', businessId: 'b-1', business, user: null },
    ]);
    const { data } = await h.svc.getAuditLogs();
    expect(data).toEqual([
      {
        id: 'l-1',
        businessId: 'b-1',
        user: null,
        restaurantId: 'b-1',
        business,
        restaurant: business,
      },
    ]);
  });
});

// ── 18. User security, settings, webhooks ────────────────────────────────

describe('user security actions', () => {
  it.each([
    ['adminDisable2FA', (h: H) => h.svc.adminDisable2FA('u-1', CTX)],
    [
      'adminForceVerifyEmail',
      (h: H) => h.svc.adminForceVerifyEmail('u-1', CTX),
    ],
  ])('%s throws NotFound for a missing user', async (_name, run) => {
    await expectHttp(run(makeService()), NotFoundException, {
      message: 'User not found',
    });
  });

  it('adminDisable2FA removes the factor and audits', async () => {
    const h = makeService();
    h.prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      twoFactorEnabled: true,
    });
    await expect(h.svc.adminDisable2FA('u-1', CTX)).resolves.toEqual({
      message: '2FA disabled successfully',
    });
    expect(h.tx.twoFactor.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    expect(h.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { twoFactorEnabled: false },
    });
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.user.disable_2fa',
        targetType: 'user',
        targetId: 'u-1',
        before: { twoFactorEnabled: true },
        after: { twoFactorEnabled: false },
      }),
    );
  });

  it('adminForceVerifyEmail verifies and audits', async () => {
    const h = makeService();
    h.prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      emailVerified: false,
    });
    h.tx.user.update.mockResolvedValue({ id: 'u-1', emailVerified: true });
    await expect(h.svc.adminForceVerifyEmail('u-1', CTX)).resolves.toEqual({
      id: 'u-1',
      emailVerified: true,
    });
    expect(h.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { emailVerified: true },
      select: { id: true, emailVerified: true },
    });
    expect(dataOf(h.tx.platformAuditLog.create)).toMatchObject({
      action: 'admin.user.force_verify_email',
      before: { emailVerified: false },
      after: { emailVerified: true },
    });
  });
});

describe('sessions', () => {
  it('adminListUserSessions maps the 50 newest, never the token', async () => {
    const h = makeService();
    h.prisma.session.findMany.mockResolvedValue([
      {
        id: 'se-1',
        token: 'secret',
        ipAddress: '1.1.1.1',
        userAgent: 'ua',
        createdAt: NOW,
        expiresAt: at(DAY),
        userId: 'u-1',
      },
    ]);
    await expect(h.svc.adminListUserSessions('u-1')).resolves.toEqual([
      {
        id: 'se-1',
        ipAddress: '1.1.1.1',
        userAgent: 'ua',
        createdAt: NOW,
        expiresAt: at(DAY),
        isCurrent: false,
      },
    ]);
    expect(h.prisma.session.findMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  });

  it("adminRevokeSession refuses a session that isn't the user's", async () => {
    const h = makeService();
    await expectHttp(
      h.svc.adminRevokeSession('u-1', 'se-9', CTX),
      NotFoundException,
      { message: 'Session not found' },
    );
    expect(h.prisma.session.findFirst).toHaveBeenCalledWith({
      where: { id: 'se-9', userId: 'u-1' },
      select: { id: true },
    });
    expect(h.tx.session.delete).not.toHaveBeenCalled();
  });

  it('adminRevokeSession deletes and audits', async () => {
    const h = makeService();
    h.prisma.session.findFirst.mockResolvedValue({ id: 'se-1' });
    await h.svc.adminRevokeSession('u-1', 'se-1', CTX);
    expect(h.tx.session.delete).toHaveBeenCalledWith({ where: { id: 'se-1' } });
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.user.revoke_session',
        targetType: 'session',
        targetId: 'se-1',
        after: { userId: 'u-1' },
      }),
    );
  });

  it('adminRevokeAllSessions returns and audits the count', async () => {
    const h = makeService();
    h.tx.session.deleteMany.mockResolvedValue({ count: 4 });
    await expect(h.svc.adminRevokeAllSessions('u-1', CTX)).resolves.toEqual({
      count: 4,
    });
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.user.revoke_all_sessions',
        targetType: 'user',
        targetId: 'u-1',
        after: { sessionsRevoked: 4 },
      }),
    );
  });
});

const DEFAULT_SETTINGS = {
  'platform.support_email': '',
  'platform.maintenance_mode': 'false',
  'platform.registration_enabled': 'true',
  'platform.default_plan_slug': 'free',
  'platform.max_free_businesses': '1',
  'platform.require_email_verification': 'true',
};

describe('platform settings', () => {
  it('getPlatformSettings overlays stored values on the defaults', async () => {
    const h = makeService();
    h.prisma.platformSetting.findMany.mockResolvedValue([
      { key: 'platform.name', value: 'Luna X' },
      { key: 'custom.key', value: 'y' },
    ]);
    await expect(h.svc.getPlatformSettings()).resolves.toEqual({
      'platform.name': 'Luna X',
      ...DEFAULT_SETTINGS,
      'custom.key': 'y',
    });
  });

  it('updatePlatformSettings ignores unknown keys and non-strings', async () => {
    const h = makeService();
    h.tx.platformSetting.findMany.mockResolvedValue([
      { key: 'platform.maintenance_mode', value: 'false' },
    ]);
    await h.svc.updatePlatformSettings(
      {
        'platform.maintenance_mode': 'true',
        bogus: 'x',
        'platform.name': 5 as never,
      },
      CTX,
    );
    expect(h.tx.platformSetting.findMany).toHaveBeenCalledWith({
      where: { key: { in: ['platform.maintenance_mode'] } },
      select: { key: true, value: true },
    });
    expect(h.tx.platformSetting.upsert).toHaveBeenCalledTimes(1);
    expect(h.tx.platformSetting.upsert).toHaveBeenCalledWith({
      where: { key: 'platform.maintenance_mode' },
      create: {
        key: 'platform.maintenance_mode',
        value: 'true',
        updatedBy: 'admin-1',
      },
      update: { value: 'true', updatedBy: 'admin-1' },
    });
  });

  it('updatePlatformSettings audits before/after and returns the settings', async () => {
    const h = makeService();
    h.tx.platformSetting.findMany.mockResolvedValue([
      { key: 'platform.maintenance_mode', value: 'false' },
    ]);
    const result = await h.svc.updatePlatformSettings(
      { 'platform.maintenance_mode': 'true' },
      CTX,
    );
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.settings.update',
        targetType: 'platform_settings',
        before: { 'platform.maintenance_mode': 'false' },
        after: { 'platform.maintenance_mode': 'true' },
      }),
    );
    expect(result).toMatchObject(DEFAULT_SETTINGS);
    expect(h.prisma.platformSetting.findMany).toHaveBeenCalledTimes(1);
  });

  it('updatePlatformSettings refuses when nothing is valid', async () => {
    const h = makeService();
    await expectHttp(
      h.svc.updatePlatformSettings({ bogus: 'x' }, CTX),
      BadRequestException,
      {
        message: 'No valid settings to update',
      },
    );
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

const RETRIED = {
  id: 'wh-1',
  eventType: 'payment.failed',
  status: 'processed',
  attempts: 2,
};

function retryService(status: string | null, reclaim = true) {
  const h = makeService();
  h.prisma.webhookEvent.findUnique
    .mockResolvedValueOnce(
      status && {
        id: 'wh-1',
        status,
        eventType: 'payment.failed',
        businessId: 'b-1',
      },
    )
    .mockResolvedValueOnce(RETRIED);
  h.billingWebhooks.reclaim.mockResolvedValue(reclaim);
  return h;
}

describe('retryWebhookEvent', () => {
  it('throws NotFound for a missing event', async () => {
    await expectHttp(
      retryService(null).svc.retryWebhookEvent('wh-1', CTX),
      NotFoundException,
      {
        message: 'Webhook event not found',
      },
    );
  });

  it.each(['processed', 'processing'])('refuses a %s event', async (status) => {
    const h = retryService(status);
    await expectHttp(
      h.svc.retryWebhookEvent('wh-1', CTX),
      BadRequestException,
      {
        message: 'Only failed or needs-attention webhook events can be retried',
      },
    );
    expect(h.billingWebhooks.reclaim).not.toHaveBeenCalled();
  });

  it('WEBHOOK_IN_FLIGHT when the claim fails, without audit or processing', async () => {
    const h = retryService('failed', false);
    await expectHttp(h.svc.retryWebhookEvent('wh-1', CTX), ConflictException, {
      code: 'WEBHOOK_IN_FLIGHT',
      message: 'That event is being processed right now. Try again shortly.',
    });
    expect(h.prisma.platformAuditLog.create).not.toHaveBeenCalled();
    expect(h.billingWebhooks.process).not.toHaveBeenCalled();
  });

  it.each(['failed', 'needs_attention'])(
    'retries a %s event: claim, audit, process',
    async (status) => {
      const h = retryService(status);
      await expect(h.svc.retryWebhookEvent('wh-1', CTX)).resolves.toEqual(
        RETRIED,
      );
      expect(h.billingWebhooks.reclaim).toHaveBeenCalledWith('wh-1', {
        force: true,
      });
      expect(h.prisma.platformAuditLog.create).toHaveBeenCalledWith(
        platformRow({
          action: 'admin.webhook.retry',
          targetType: 'webhook_event',
          targetId: 'wh-1',
          businessId: 'b-1',
          before: { status, eventType: 'payment.failed' },
        }),
      );
      expect(order(h.billingWebhooks.reclaim)).toBeLessThan(
        order(h.prisma.platformAuditLog.create),
      );
      expect(order(h.prisma.platformAuditLog.create)).toBeLessThan(
        order(h.billingWebhooks.process),
      );
    },
  );

  it('still returns the row when processing throws', async () => {
    const h = retryService('failed');
    h.billingWebhooks.process.mockRejectedValue(new Error('boom'));
    await expect(h.svc.retryWebhookEvent('wh-1', CTX)).resolves.toEqual(
      RETRIED,
    );
  });
});

const webhookEvent = (over: Row = {}) => ({
  id: 'wh-1',
  businessId: 'b-1',
  gatewaySubscriptionId: null,
  dodoSubscriptionId: null,
  payload: {
    data: { customer: { email: 'a@x.test' }, note: 'call 98765 43210' },
  },
  ...over,
});

describe('getWebhookEventDetail', () => {
  it('returns null for a missing event', async () => {
    await expect(
      makeService().svc.getWebhookEventDetail('wh-x'),
    ).resolves.toBeNull();
  });

  it.each([
    [
      'the gateway id first',
      { gatewaySubscriptionId: 'sub_g', dodoSubscriptionId: 'sub_d' },
      'sub_g',
    ],
    ['the Dodo id as fallback', { dodoSubscriptionId: 'sub_d' }, 'sub_d'],
  ])('looks the subscription up by %s', async (_label, over, id) => {
    const h = makeService();
    h.prisma.webhookEvent.findUnique.mockResolvedValue(webhookEvent(over));
    await h.svc.getWebhookEventDetail('wh-1');
    expect(argOf(h.prisma.subscription.findFirst).where).toEqual({
      OR: [{ dodoSubscriptionId: id }, { razorpaySubscriptionId: id }],
    });
  });

  it('redacts the payload and adds names and aliases', async () => {
    const h = makeService();
    h.prisma.webhookEvent.findUnique.mockResolvedValue(
      webhookEvent({ dodoSubscriptionId: 'sub_d' }),
    );
    h.prisma.subscription.findFirst.mockResolvedValue({
      id: 's-1',
      businessId: 'b-1',
    });
    h.prisma.business.findMany.mockResolvedValue([{ id: 'b-1', name: 'Cafe' }]);
    await expect(h.svc.getWebhookEventDetail('wh-1')).resolves.toMatchObject({
      restaurantId: 'b-1',
      businessName: 'Cafe',
      payload: {
        data: { customer: { email: '[redacted]' }, note: 'call [redacted]' },
      },
      subscription: { id: 's-1', businessId: 'b-1', restaurantId: 'b-1' },
    });
  });

  it('no subscription ids: no lookup, subscription null', async () => {
    const h = makeService();
    h.prisma.webhookEvent.findUnique.mockResolvedValue(
      webhookEvent({ businessId: null }),
    );
    await expect(h.svc.getWebhookEventDetail('wh-1')).resolves.toMatchObject({
      subscription: null,
      businessName: null,
    });
    expect(h.prisma.subscription.findFirst).not.toHaveBeenCalled();
    expect(h.prisma.business.findMany).not.toHaveBeenCalled();
  });
});

// ── 19. redactWebhookPayload ─────────────────────────────────────────────

const nest = (levels: number, leaf: unknown): unknown =>
  levels === 0 ? leaf : { k: nest(levels - 1, leaf) };

describe('redactWebhookPayload limits', () => {
  it('keeps values down to depth 8 and cuts deeper ones', () => {
    expect(redactWebhookPayload(nest(8, 'leaf'))).toEqual(nest(8, 'leaf'));
    expect(redactWebhookPayload(nest(9, 'leaf'))).toEqual(nest(9, '[…]'));
    expect(redactWebhookPayload(nest(12, 'leaf'))).toEqual(nest(9, '[…]'));
  });

  it('keeps the first 50 array items', () => {
    const list = Array.from({ length: 60 }, (_, i) => i);
    expect(redactWebhookPayload(list)).toEqual(list.slice(0, 50));
  });
});
