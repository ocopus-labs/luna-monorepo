/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { USER_ROLES } from '@ocopus/domain';
import { encryptField } from 'src/lib/crypto';
import {
  PushDispatchService,
  RetryablePushError,
} from './push-dispatch.service';
import { buildTestContent } from './push-payload';
import type { PushCounterStore } from './push-caps';
import type { SendOutcome } from './senders/push-sender';

const NOW = new Date('2026-10-13T08:00:00Z'); // 13:30 in Asia/Kolkata
const TOKEN = 'fcm-token:APA91b' + 'z'.repeat(140);
const BIZ = 'biz-A';

// ── A tiny Prisma `where` evaluator, so the device / business / ban rules
// are tested against what the queries actually say, not against stubs. ──

function matches(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]: [string, any]) => {
    if (key === 'OR') return (cond as any[]).some((w) => matches(row, w));
    if (key === 'AND') return (cond as any[]).every((w) => matches(row, w));
    const value = row?.[key];
    if (cond === null) return value === null || value === undefined;
    if (typeof cond !== 'object' || cond instanceof Date) return value === cond;
    if ('in' in cond) return (cond.in as unknown[]).includes(value);
    if ('not' in cond) return value !== cond.not;
    if ('some' in cond)
      return (value ?? []).some((v: any) => matches(v, cond.some));
    if (value === null || value === undefined) return false;
    return matches(value, cond);
  });
}

function config(outcome: SendOutcome = { kind: 'sent' }) {
  const send = jest.fn(async () => outcome);
  return {
    send,
    svc: {
      enabled: true,
      channels: () => ({ webpush: true, fcm: true, apns: true }),
      sender: () => ({ channel: 'fcm', enabled: true, send }),
    } as any,
  };
}

const counters = (
  values: Record<string, number | null> = {},
): PushCounterStore & { calls: string[] } => {
  const calls: string[] = [];
  const seen = new Map<string, number>();
  return {
    calls,
    async incrBy(key, by) {
      calls.push(key);
      if (key in values) return values[key];
      const n = (seen.get(key) ?? 0) + by;
      seen.set(key, n);
      return n;
    },
  };
};

const queue = () => ({ addBulk: jest.fn(async () => []) }) as any;

interface World {
  subs: any[];
  members: any[];
  logs: any[];
}

/** A pos_test-shaped world: subscriptions with devices and business rows, members with users. */
function prismaOf(world: World, over: any = {}) {
  const prisma: any = {
    // i18n PR 5: each recipient's language (`over.languages`: userId → tag).
    user: {
      findMany: jest.fn(async ({ where }: any) =>
        (where.id.in as string[]).map((id) => ({
          id,
          preferences: over.languages?.[id]
            ? { language: over.languages[id] }
            : {},
        })),
      ),
    },
    restaurant: {
      findUnique: jest.fn(async () => ({
        id: BIZ,
        name: 'Spice Route',
        type: 'restaurant',
        slug: 'spice-route',
        timezone: 'Asia/Kolkata',
        status: 'active',
        enabledFeatures: ['qr-ordering', 'inventory'],
        settings: {},
        ...(over.business ?? {}),
      })),
    },
    businessUser: {
      findMany: jest.fn(async ({ where, select }: any) =>
        world.members
          .filter((m) => matches(m, where))
          .map((m) =>
            select?.user
              ? m
              : { userId: m.userId, role: m.role, permissions: m.permissions },
          ),
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          world.members.find((m) => matches(m, where)) ?? null,
      ),
    },
    pushSubscription: {
      findMany: jest.fn(async ({ where }: any) =>
        world.subs
          .filter((s) => matches(s, where))
          .map((s) => ({
            ...s,
            businesses: s.businesses.filter((b: any) => b.restaurantId === BIZ),
          })),
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          world.subs.find((s) => matches(s, where)) ?? null,
      ),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 1 })),
    },
    order: {
      findFirst: jest.fn(async () => over.order ?? QR_ORDER_ROW),
      count: jest.fn(async () => 2),
    },
    staffShift: {
      count: jest.fn(async () => 1),
      findMany: jest.fn(async () => [{ userId: 'staff' }]),
    },
    notificationLog: {
      create: jest.fn(async ({ data }: any) => {
        world.logs.push(data);
        return data;
      }),
      findFirst: jest.fn(
        async ({ where }: any) =>
          world.logs.find(
            (l) =>
              l.restaurantId === where.restaurantId &&
              l.metadata?.dedupe === where.metadata?.equals,
          ) ?? null,
      ),
    },
  };
  return prisma;
}

const member = (
  userId: string,
  role: string,
  user: any = { banned: false, banExpires: null },
) => ({
  restaurantId: BIZ,
  userId,
  role,
  status: 'active',
  permissions: [],
  user,
});

const sub = (userId: string, over: any = {}) => ({
  id: `s-${userId}`,
  userId,
  channel: 'fcm',
  tokenCiphertext: TOKEN,
  endpoint: null,
  p256dh: null,
  auth: null,
  failureCount: 0,
  disabledAt: null,
  deviceId: null,
  device: null,
  businesses: [
    {
      restaurantId: BIZ,
      enabled: true,
      events: { daily_summary: true, qr_waiting: true, order_ready: true },
      quietStart: null,
      quietEnd: null,
    },
  ],
  ...over,
});

/** A real-shaped QR order row: money, customer PII, item names and prices. */
const QR_ORDER_ROW = {
  id: 'ord-1',
  status: 'pending_approval',
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  staffId: null,
  acceptedById: null,
  dailyNumber: 41,
  orderNumber: 'ORD-20261013-0041',
  tableNumber: '4',
  items: [
    {
      name: 'Paneer Tikka Masala',
      quantity: 2,
      price: 349,
      notes: 'no onion, allergy',
    },
    { name: 'Garlic Naan', quantity: 1, price: 60 },
  ],
  pricing: { subtotal: 1180.5, tax: 59.03, total: 1239.53 },
  balanceDue: 1239.53,
  customerInfo: {
    name: 'Priya Sharma',
    phone: '+919876543210',
    email: 'priya@example.test',
  },
  deliveryAddress: '12 MG Road, Bengaluru',
  createdAt: new Date(NOW.getTime() - 4 * 60_000),
};

const MONEY =
  /₹|\bRs\.?\b|\bINR\b|rupee|\btotal\b|\bamount\b|\bpaid\b|\bdue\b|\d+\.\d{2}\b|1239|1180|349\b/i;
const PII = [
  'Priya',
  'Sharma',
  '9876543210',
  'priya@example.test',
  'MG Road',
  'Paneer Tikka',
  'Garlic Naan',
  'allergy',
];

const sendJob = (businessId: string | null = BIZ, userId = 'owner') => ({
  subscriptionId: `s-${userId}`,
  userId,
  businessId,
  content: buildTestContent('Luna', 'https://x', NOW),
});

// ── Delivery ────────────────────────────────────────────────────────────────

describe('PushDispatchService.deliver (status → prune mapping)', () => {
  function world(subOver: any = {}, memberOver: any = null): World {
    return {
      subs: [sub('owner', subOver)],
      members: [memberOver ?? member('owner', USER_ROLES.RESTAURANT_OWNER)],
      logs: [],
    };
  }

  it('sent: records lastSuccessAt and resets the failure count', async () => {
    const prisma = prismaOf(world());
    const { svc, send } = config({ kind: 'sent' });
    const d = new PushDispatchService(prisma, svc, queue());
    await expect(d.deliver(sendJob(), { made: 0, max: 3 })).resolves.toBe(
      'sent',
    );
    expect(send).toHaveBeenCalledWith(
      { channel: 'fcm', token: TOKEN },
      expect.anything(),
    );
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 's-owner', userId: 'owner' },
      data: { lastSuccessAt: expect.any(Date), failureCount: 0 },
    });
    expect(d.metrics.get('push_sent{channel=fcm}')).toBe(1);
  });

  it('prune: deletes the subscription (cascade drops its business rows)', async () => {
    const prisma = prismaOf(world());
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'prune', reason: 'fcm 404 UNREGISTERED' }).svc,
      queue(),
    );
    await expect(d.deliver(sendJob(), { made: 0, max: 3 })).resolves.toBe(
      'prune',
    );
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 's-owner', userId: 'owner' },
    });
  });

  it('retry: throws for BullMQ until the last attempt, then records a failure', async () => {
    const prisma = prismaOf(world());
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'retry', reason: 'fcm 503 UNAVAILABLE' }).svc,
      queue(),
    );
    await expect(
      d.deliver(sendJob(), { made: 0, max: 3 }),
    ).rejects.toBeInstanceOf(RetryablePushError);
    expect(prisma.pushSubscription.updateMany).not.toHaveBeenCalled();
    await expect(d.deliver(sendJob(), { made: 2, max: 3 })).resolves.toBe(
      'retry',
    );
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 's-owner', userId: 'owner' },
      data: { failureCount: 1, lastFailureAt: expect.any(Date) },
    });
  });

  it('failed: counts, and disables the subscription at the 5th failure', async () => {
    const prisma = prismaOf(world({ failureCount: 4 }));
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'failed', reason: 'fcm 403 PERMISSION_DENIED' }).svc,
      queue(),
    );
    await expect(d.deliver(sendJob(), { made: 0, max: 3 })).resolves.toBe(
      'failed',
    );
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 's-owner', userId: 'owner' },
      data: {
        failureCount: 5,
        lastFailureAt: expect.any(Date),
        disabledAt: expect.any(Date),
      },
    });
  });

  it('drop: logs only (a payload bug), no retry, no count', async () => {
    const prisma = prismaOf(world());
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'drop', reason: 'payload' }).svc,
      queue(),
    );
    await expect(d.deliver(sendJob(), { made: 0, max: 3 })).resolves.toBe(
      'drop',
    );
    expect(prisma.pushSubscription.updateMany).not.toHaveBeenCalled();
    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('decrypts the token only for the send', async () => {
    const env = process.env.FIELD_ENCRYPTION_KEY;
    process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
    try {
      const prisma = prismaOf(world({ tokenCiphertext: encryptField(TOKEN) }));
      const { svc, send } = config();
      await new PushDispatchService(prisma, svc, queue()).deliver(sendJob(), {
        made: 0,
        max: 3,
      });
      expect(send).toHaveBeenCalledWith(
        { channel: 'fcm', token: TOKEN },
        expect.anything(),
      );
    } finally {
      process.env.FIELD_ENCRYPTION_KEY = env;
    }
  });

  // M1: access is re-checked at send time.
  it.each([
    [
      'the subscription moved to another user',
      { userId: 'someone-else' },
      null,
    ],
    ['the subscription was disabled', { disabledAt: NOW }, null],
    [
      'the business was switched off on the device',
      { businesses: [{ restaurantId: BIZ, enabled: false }] },
      null,
    ],
    ['the business row is gone', { businesses: [] }, null],
    [
      'the member was removed',
      {},
      { ...member('owner', USER_ROLES.RESTAURANT_OWNER), status: 'removed' },
    ],
    [
      'the user is banned (H1)',
      {},
      member('owner', USER_ROLES.RESTAURANT_OWNER, {
        banned: true,
        banExpires: null,
      }),
    ],
    [
      'the device was revoked (M3)',
      {
        deviceId: 'd1',
        device: { kind: 'personal', restaurantId: null, revokedAt: NOW },
      },
      null,
    ],
    [
      'the shared device is paired to another business (M2)',
      {
        deviceId: 'd1',
        device: { kind: 'shared', restaurantId: 'biz-B', revokedAt: null },
      },
      null,
    ],
  ])('skips when %s', async (_why, subOver, memberOver) => {
    const prisma = prismaOf(world(subOver, memberOver));
    const { svc, send } = config();
    await expect(
      new PushDispatchService(prisma, svc, queue()).deliver(sendJob(), {
        made: 0,
        max: 3,
      }),
    ).resolves.toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });

  it('a ban that expired no longer blocks; a shared device of this business is fine', async () => {
    const expired = member('owner', USER_ROLES.RESTAURANT_OWNER, {
      banned: true,
      banExpires: new Date(Date.now() - 1000),
    });
    const prisma = prismaOf(
      world(
        {
          deviceId: 'd1',
          device: { kind: 'shared', restaurantId: BIZ, revokedAt: null },
        },
        expired,
      ),
    );
    const { svc, send } = config();
    await new PushDispatchService(prisma, svc, queue()).deliver(sendJob(), {
      made: 0,
      max: 3,
    });
    expect(send).toHaveBeenCalled();
  });

  it('a test push (no business) still skips a revoked device', async () => {
    const prisma = prismaOf(
      world({ deviceId: 'd1', device: { kind: 'personal', revokedAt: NOW } }),
    );
    const { svc, send } = config();
    await expect(
      new PushDispatchService(prisma, svc, queue()).deliver(sendJob(null), {
        made: 0,
        max: 3,
      }),
    ).resolves.toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });
});

// ── Fan-out ─────────────────────────────────────────────────────────────────

describe('PushDispatchService.fanOut', () => {
  const MEMBERS = [
    member('owner', USER_ROLES.RESTAURANT_OWNER),
    member('mgr', USER_ROLES.MANAGER),
    member('staff', USER_ROLES.STAFF),
    member('acct', USER_ROLES.ACCOUNTANT),
  ];
  const world = (over: Partial<World> = {}): World => ({
    members: MEMBERS,
    subs: ['owner', 'mgr', 'staff', 'acct'].map((u) => sub(u)),
    logs: [],
    ...over,
  });
  const queuedUsers = (q: any) =>
    q.addBulk.mock.calls[0][0].map((j: any) => j.data.userId).sort();

  function make(w: World = world(), over: any = {}, store = counters()) {
    const prisma = prismaOf(w, over);
    const q = queue();
    const d = new PushDispatchService(prisma, config().svc, q);
    d.setCounterStore(store);
    return { prisma, q, d };
  }

  it('E7 reaches owners/managers only: never STAFF or ACCOUNTANT', async () => {
    const { prisma, q, d } = make();
    const r = await d.fanOut(
      { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-12' },
      'k',
      NOW,
    );
    expect(r.status).toBe('sent');
    expect(queuedUsers(q)).toEqual(['mgr', 'owner']);
    expect(
      prisma.businessUser.findMany.mock.calls[0][0].where.role.in,
    ).not.toContain(USER_ROLES.STAFF);
    expect(
      prisma.businessUser.findMany.mock.calls[0][0].where.role.in,
    ).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it('E8 (BE-NAT-01): a waiting request reaches owners (on by default), never the requester, STAFF or ACCOUNTANT; the log lists who got it', async () => {
    const w = world();
    const { prisma, q, d } = make(w);
    prisma.managerApprovalRequest = {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === 'mar-1' &&
        where.restaurantId === BIZ &&
        where.status === 'pending' &&
        where.expiresAt.gt instanceof Date
          ? { id: 'mar-1' }
          : null,
      ),
    };
    const r = await d.fanOut(
      {
        event: 'approval_request',
        businessId: BIZ,
        requestId: 'mar-1',
        actorUserId: 'staff',
      },
      'k',
      NOW,
    );
    expect(r.status).toBe('sent');
    // Managers opt in (on by default for owners only, brief §6.3).
    expect(queuedUsers(q)).toEqual(['owner']);
    const content = q.addBulk.mock.calls[0][0][0].data.content;
    expect(content.path).toBe('/restaurant/spice-route/owner?approval=mar-1');
    expect(JSON.stringify(content)).not.toMatch(MONEY);
    expect(w.logs[0].metadata).toMatchObject({
      event: 'approval_request',
      userIds: ['owner'],
      path: '/restaurant/spice-route/owner?approval=mar-1',
    });
  });

  it('E8: a request already decided or expired sends nothing', async () => {
    const { prisma, q, d } = make();
    prisma.managerApprovalRequest = { findFirst: jest.fn(async () => null) };
    await expect(
      d.fanOut(
        { event: 'approval_request', businessId: BIZ, requestId: 'mar-1' },
        'k',
        NOW,
      ),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'stale' });
    expect(q.addBulk).not.toHaveBeenCalled();
  });

  it('E7 goes once per business day: a durable marker and a Redis first-hit stop a repeat', async () => {
    const w = world();
    const first = make(w);
    await first.d.fanOut(
      { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-12' },
      'k1',
      NOW,
    );
    expect(w.logs[0].metadata.dedupe).toBe(`e7:${BIZ}:2026-10-12`);
    // A new process (fresh Redis view): the notification_logs marker holds.
    const again = make(w);
    await expect(
      again.d.fanOut(
        { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-12' },
        'k2',
        NOW,
      ),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'already_sent' });
    // Same process, log write lost: Redis says it went.
    const store = counters();
    const lost = make(world(), {}, store);
    await lost.d.fanOut(
      { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-13' },
      'k3',
      NOW,
    );
    lost.prisma.notificationLog.findFirst.mockResolvedValue(null);
    await expect(
      lost.d.fanOut(
        { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-13' },
        'k4',
        NOW,
      ),
    ).resolves.toMatchObject({ reason: 'already_sent' });
  });

  it('H1: a banned member gets nothing (an expired ban doesn’t count)', async () => {
    const members = [
      member('owner', USER_ROLES.RESTAURANT_OWNER, {
        banned: true,
        banExpires: null,
      }),
      member('mgr', USER_ROLES.MANAGER, {
        banned: true,
        banExpires: new Date(NOW.getTime() - 1000),
      }),
    ];
    const { q, d } = make(world({ members }));
    await d.fanOut(
      { event: 'daily_summary', businessId: BIZ, businessDay: '2026-10-12' },
      'k',
      NOW,
    );
    expect(queuedUsers(q)).toEqual(['mgr']);
  });

  it('M2/M3: skips a shared till paired to another business and a revoked device', async () => {
    const subs = [
      sub('owner', {
        deviceId: 'till-B',
        device: { kind: 'shared', restaurantId: 'biz-B', revokedAt: null },
      }),
      sub('mgr', {
        deviceId: 'old',
        device: { kind: 'personal', restaurantId: null, revokedAt: NOW },
      }),
      sub('staff', {
        deviceId: 'till-A',
        device: { kind: 'shared', restaurantId: BIZ, revokedAt: null },
      }),
    ];
    const { q, d } = make(world({ subs }));
    await d.fanOut(
      { event: 'qr_waiting', businessId: BIZ, orderId: 'ord-1' },
      'k',
      NOW,
    );
    expect(queuedUsers(q)).toEqual(['staff']);
  });

  it('skips a device whose business row is switched off', async () => {
    const subs = [
      sub('owner', {
        businesses: [{ restaurantId: BIZ, enabled: false, events: {} }],
      }),
    ];
    const { q, d } = make(world({ subs }));
    await expect(
      d.fanOut({ event: 'daily_summary', businessId: BIZ }, 'k', NOW),
    ).resolves.toMatchObject({
      reason: 'no_devices',
    });
    expect(q.addBulk).not.toHaveBeenCalled();
  });

  it('scopes every read by the business (tenant isolation)', async () => {
    const { prisma, d } = make();
    await d.fanOut(
      { event: 'qr_waiting', businessId: BIZ, orderId: 'ord-1' },
      'k',
      NOW,
    );
    expect(prisma.businessUser.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: BIZ,
      status: 'active',
    });
    expect(prisma.order.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'ord-1',
      restaurantId: BIZ,
    });
    expect(prisma.order.count.mock.calls[0][0].where).toMatchObject({
      restaurantId: BIZ,
    });
    expect(
      prisma.pushSubscription.findMany.mock.calls[0][0].where.businesses,
    ).toEqual({
      some: { restaurantId: BIZ, enabled: true },
    });
    expect(prisma.staffShift.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: BIZ,
    });
  });

  it('E1 from a real-shaped order row: every queued payload is free of money and PII', async () => {
    const { prisma, q, d } = make();
    await d.fanOut(
      { event: 'qr_waiting', businessId: BIZ, orderId: 'ord-1' },
      'push-e1-ord-1',
      NOW,
    );
    // The order read never asks for customer data, pricing or balance.
    const select = prisma.order.findFirst.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('customerInfo');
    expect(select).not.toHaveProperty('pricing');
    expect(select).not.toHaveProperty('balanceDue');
    const jobs = q.addBulk.mock.calls[0][0];
    expect(jobs.map((j: any) => j.data.userId).sort()).toEqual([
      'mgr',
      'owner',
      'staff',
    ]);
    for (const job of jobs) {
      const bytes = JSON.stringify(job.data.content);
      expect(bytes).not.toMatch(MONEY);
      for (const needle of PII) expect(bytes).not.toContain(needle);
    }
    expect(jobs[0].data.content.body).toBe(
      '#41 · 3 items. 2 orders waiting to accept.',
    );
    expect(jobs.map((j: any) => j.opts.jobId)).toContain(
      'push-push-e1-ord-1-s-owner',
    );
    const log = prisma.notificationLog.create.mock.calls[0][0].data;
    expect(log).toMatchObject({
      restaurantId: BIZ,
      type: 'push',
      recipient: '3 devices',
    });
    expect(JSON.stringify(log)).not.toMatch(MONEY);
    for (const needle of PII) expect(JSON.stringify(log)).not.toContain(needle);
    expect(JSON.stringify(log)).not.toContain(TOKEN);
  });

  it('skips a stale event: the order was already decided', async () => {
    const { q, d } = make(world(), {
      order: { ...QR_ORDER_ROW, status: 'active' },
    });
    await expect(
      d.fanOut(
        {
          event: 'manager_approval',
          businessId: BIZ,
          orderId: 'ord-1',
          escalation: true,
        },
        'k',
        NOW,
      ),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'stale' });
    expect(q.addBulk).not.toHaveBeenCalled();
  });

  it('skips when the feature is off or the business is not active', async () => {
    const off = make(world(), { business: { enabledFeatures: [] } });
    await expect(
      off.d.fanOut(
        { event: 'qr_waiting', businessId: BIZ, orderId: 'o' },
        'k',
        NOW,
      ),
    ).resolves.toMatchObject({
      reason: 'feature_off',
    });
    const suspended = make(world(), { business: { status: 'suspended' } });
    await expect(
      suspended.d.fanOut({ event: 'daily_summary', businessId: BIZ }, 'k', NOW),
    ).resolves.toMatchObject({
      reason: 'business_inactive',
    });
  });

  it('per-user cap: the 31st push in the hour becomes one summary, later ones drop', async () => {
    const { q, d } = make(
      world(),
      {},
      counters({ [`u:${BIZ}:owner`]: 31, [`u:${BIZ}:mgr`]: 40 }),
    );
    await d.fanOut({ event: 'daily_summary', businessId: BIZ }, 'k', NOW);
    const jobs = q.addBulk.mock.calls[0][0];
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data.userId).toBe('owner');
    expect(jobs[0].data.content.kind).toBe('cap_summary');
  });

  it('per-business cap: over 1000/h stops the fan-out', async () => {
    const { q, d } = make(world(), {}, counters({ [`b:${BIZ}`]: 1001 }));
    await expect(
      d.fanOut({ event: 'daily_summary', businessId: BIZ }, 'k', NOW),
    ).resolves.toMatchObject({
      status: 'skipped',
      reason: 'business_cap',
    });
    expect(q.addBulk).not.toHaveBeenCalled();
  });

  it('does nothing while push is off', async () => {
    const prisma = prismaOf(world());
    const d = new PushDispatchService(
      prisma,
      { ...config().svc, enabled: false },
      queue(),
    );
    await expect(
      d.fanOut({ event: 'daily_summary', businessId: BIZ }, 'k', NOW),
    ).resolves.toMatchObject({
      reason: 'push_off',
    });
    expect(prisma.restaurant.findUnique).not.toHaveBeenCalled();
  });
});
