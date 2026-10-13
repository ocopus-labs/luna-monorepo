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

// ── Delivery ────────────────────────────────────────────────────────────────

describe('PushDispatchService.deliver (status → prune mapping)', () => {
  function prismaWith(sub: any) {
    return {
      pushSubscription: {
        findFirst: jest.fn(async ({ where }: any) =>
          sub && where.id === sub.id && where.userId === sub.userId
            ? sub
            : null,
        ),
        updateMany: jest.fn(async () => ({ count: 1 })),
        deleteMany: jest.fn(async () => ({ count: 1 })),
      },
    } as any;
  }
  const SUB = {
    id: 'sub-1',
    userId: 'u1',
    channel: 'fcm',
    tokenCiphertext: TOKEN,
    endpoint: null,
    p256dh: null,
    auth: null,
    failureCount: 0,
    disabledAt: null,
  };
  const job = {
    subscriptionId: 'sub-1',
    userId: 'u1',
    businessId: 'biz',
    content: buildTestContent('Luna', 'https://x', NOW),
  };

  it('sent: records lastSuccessAt and resets the failure count', async () => {
    const prisma = prismaWith(SUB);
    const { svc, send } = config({ kind: 'sent' });
    const d = new PushDispatchService(prisma, svc, queue());
    await expect(d.deliver(job, { made: 0, max: 3 })).resolves.toBe('sent');
    expect(send).toHaveBeenCalledWith(
      { channel: 'fcm', token: TOKEN },
      job.content,
    );
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', userId: 'u1' },
      data: { lastSuccessAt: expect.any(Date), failureCount: 0 },
    });
    expect(d.metrics.get('push_sent{channel=fcm}')).toBe(1);
  });

  it('prune: deletes the subscription (cascade drops its business rows)', async () => {
    const prisma = prismaWith(SUB);
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'prune', reason: 'fcm 404 UNREGISTERED' }).svc,
      queue(),
    );
    await expect(d.deliver(job, { made: 0, max: 3 })).resolves.toBe('prune');
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', userId: 'u1' },
    });
    expect(d.metrics.get('push_pruned{channel=fcm}')).toBe(1);
  });

  it('retry: throws for BullMQ until the last attempt, then records a failure', async () => {
    const prisma = prismaWith(SUB);
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'retry', reason: 'fcm 503 UNAVAILABLE' }).svc,
      queue(),
    );
    await expect(d.deliver(job, { made: 0, max: 3 })).rejects.toBeInstanceOf(
      RetryablePushError,
    );
    expect(prisma.pushSubscription.updateMany).not.toHaveBeenCalled();
    await expect(d.deliver(job, { made: 2, max: 3 })).resolves.toBe('retry');
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', userId: 'u1' },
      data: { failureCount: 1, lastFailureAt: expect.any(Date) },
    });
  });

  it('failed: counts, and disables the subscription at the 5th failure', async () => {
    const prisma = prismaWith({ ...SUB, failureCount: 4 });
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'failed', reason: 'fcm 403 PERMISSION_DENIED' }).svc,
      queue(),
    );
    await expect(d.deliver(job, { made: 0, max: 3 })).resolves.toBe('failed');
    expect(prisma.pushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', userId: 'u1' },
      data: {
        failureCount: 5,
        lastFailureAt: expect.any(Date),
        disabledAt: expect.any(Date),
      },
    });
  });

  it('drop: logs only (a payload bug), no retry, no count', async () => {
    const prisma = prismaWith(SUB);
    const d = new PushDispatchService(
      prisma,
      config({ kind: 'drop', reason: 'fcm 400 INVALID_ARGUMENT payload' }).svc,
      queue(),
    );
    await expect(d.deliver(job, { made: 0, max: 3 })).resolves.toBe('drop');
    expect(prisma.pushSubscription.updateMany).not.toHaveBeenCalled();
    expect(prisma.pushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('skips a subscription transferred to another user since the fan-out', async () => {
    const prisma = prismaWith({ ...SUB, userId: 'someone-else' });
    const { svc, send } = config();
    const d = new PushDispatchService(prisma, svc, queue());
    await expect(d.deliver(job, { made: 0, max: 3 })).resolves.toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });

  it('decrypts the token only for the send', async () => {
    const env = process.env.FIELD_ENCRYPTION_KEY;
    process.env.FIELD_ENCRYPTION_KEY = 'b'.repeat(64);
    try {
      const prisma = prismaWith({
        ...SUB,
        tokenCiphertext: encryptField(TOKEN),
      });
      const { svc, send } = config();
      await new PushDispatchService(prisma, svc, queue()).deliver(job, {
        made: 0,
        max: 3,
      });
      expect(send).toHaveBeenCalledWith(
        { channel: 'fcm', token: TOKEN },
        job.content,
      );
    } finally {
      process.env.FIELD_ENCRYPTION_KEY = env;
    }
  });
});

// ── Fan-out ─────────────────────────────────────────────────────────────────

describe('PushDispatchService.fanOut', () => {
  const BUSINESS = {
    id: 'biz-A',
    name: 'Spice Route',
    type: 'restaurant',
    slug: 'spice-route',
    timezone: 'Asia/Kolkata',
    status: 'active',
    enabledFeatures: ['qr-ordering', 'inventory'],
    settings: {},
  };
  const MEMBERS = [
    { userId: 'owner', role: USER_ROLES.RESTAURANT_OWNER, permissions: [] },
    { userId: 'mgr', role: USER_ROLES.MANAGER, permissions: [] },
    { userId: 'staff', role: USER_ROLES.STAFF, permissions: [] },
    { userId: 'acct', role: USER_ROLES.ACCOUNTANT, permissions: [] },
  ];
  const subsFor = (ids: string[]) =>
    ids.map((u) => ({
      id: `s-${u}`,
      userId: u,
      channel: 'fcm',
      businesses: [
        {
          enabled: true,
          events: { daily_summary: true, qr_waiting: true },
          quietStart: null,
          quietEnd: null,
        },
      ],
    }));

  function prisma(over: any = {}) {
    return {
      restaurant: {
        findUnique: jest.fn(async () => over.business ?? BUSINESS),
      },
      businessUser: {
        findMany: jest.fn(async ({ where }: any) =>
          MEMBERS.filter((m) => where.role.in.includes(m.role)),
        ),
      },
      pushSubscription: {
        findMany: jest.fn(async ({ where }: any) =>
          subsFor(['owner', 'mgr', 'staff', 'acct']).filter((s) =>
            where.userId.in.includes(s.userId),
          ),
        ),
      },
      order: {
        findFirst: jest.fn(
          async () =>
            over.order ?? {
              id: 'ord-1',
              status: 'pending_approval',
              orderSource: 'customer_qr',
              orderType: 'dine_in',
              staffId: null,
              acceptedById: null,
              dailyNumber: 41,
              orderNumber: 'ORD-1',
              tableNumber: '4',
              items: [{ quantity: 2 }, { quantity: 1 }],
              createdAt: new Date(NOW.getTime() - 4 * 60_000),
            },
        ),
        count: jest.fn(async () => 2),
      },
      staffShift: {
        count: jest.fn(async () => 1),
        findMany: jest.fn(async () => [{ userId: 'staff' }]),
      },
      notificationLog: { create: jest.fn(async () => ({})) },
    } as any;
  }

  it('E7 reaches owners/managers only: never STAFF or ACCOUNTANT', async () => {
    const p = prisma();
    const q = queue();
    const d = new PushDispatchService(p, config().svc, q);
    d.setCounterStore(counters());
    const r = await d.fanOut(
      {
        event: 'daily_summary',
        businessId: 'biz-A',
        businessDay: '2026-10-12',
      },
      'k',
      NOW,
    );
    expect(r.status).toBe('sent');
    const sent = q.addBulk.mock.calls[0][0]
      .map((j: any) => j.data.userId)
      .sort();
    expect(sent).toEqual(['mgr', 'owner']);
    // STAFF and ACCOUNTANT aren't even loaded as candidates for E7.
    expect(
      p.businessUser.findMany.mock.calls[0][0].where.role.in,
    ).not.toContain(USER_ROLES.STAFF);
    expect(
      p.businessUser.findMany.mock.calls[0][0].where.role.in,
    ).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it('scopes every read by the business (tenant isolation)', async () => {
    const p = prisma();
    const d = new PushDispatchService(p, config().svc, queue());
    d.setCounterStore(counters());
    await d.fanOut(
      { event: 'qr_waiting', businessId: 'biz-A', orderId: 'ord-1' },
      'k',
      NOW,
    );
    expect(p.businessUser.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'biz-A',
      status: 'active',
    });
    expect(p.order.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'ord-1',
      restaurantId: 'biz-A',
    });
    expect(p.order.count.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'biz-A',
    });
    expect(
      p.pushSubscription.findMany.mock.calls[0][0].where.businesses,
    ).toEqual({ some: { restaurantId: 'biz-A' } });
    expect(p.staffShift.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'biz-A',
    });
  });

  it('E1 goes to on-shift STAFF and managers, with the coalesced body; logs counts only', async () => {
    const p = prisma();
    const q = queue();
    const d = new PushDispatchService(p, config().svc, q);
    d.setCounterStore(counters());
    await d.fanOut(
      { event: 'qr_waiting', businessId: 'biz-A', orderId: 'ord-1' },
      'push-e1-ord-1',
      NOW,
    );
    const jobs = q.addBulk.mock.calls[0][0];
    expect(jobs.map((j: any) => j.data.userId).sort()).toEqual([
      'mgr',
      'owner',
      'staff',
    ]);
    expect(jobs[0].data.content.body).toBe(
      '#41 · 3 items. 2 orders waiting to accept.',
    );
    expect(jobs[0].opts.jobId).toBe('push-push-e1-ord-1-s-owner');
    const log = p.notificationLog.create.mock.calls[0][0].data;
    expect(log).toMatchObject({
      restaurantId: 'biz-A',
      type: 'push',
      recipient: '3 devices',
    });
    expect(JSON.stringify(log)).not.toContain(TOKEN);
  });

  it('skips a stale event: the order was already decided', async () => {
    const p = prisma({
      order: {
        id: 'ord-1',
        status: 'active',
        orderSource: 'customer_qr',
        orderType: 'dine_in',
        dailyNumber: 1,
        orderNumber: 'X',
        items: [],
        createdAt: NOW,
      },
    });
    const q = queue();
    const d = new PushDispatchService(p, config().svc, q);
    d.setCounterStore(counters());
    await expect(
      d.fanOut(
        {
          event: 'manager_approval',
          businessId: 'biz-A',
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
    const off = new PushDispatchService(
      prisma({ business: { ...BUSINESS, enabledFeatures: [] } }),
      config().svc,
      queue(),
    );
    await expect(
      off.fanOut(
        { event: 'qr_waiting', businessId: 'biz-A', orderId: 'o' },
        'k',
        NOW,
      ),
    ).resolves.toMatchObject({
      reason: 'feature_off',
    });
    const suspended = new PushDispatchService(
      prisma({ business: { ...BUSINESS, status: 'suspended' } }),
      config().svc,
      queue(),
    );
    await expect(
      suspended.fanOut(
        { event: 'daily_summary', businessId: 'biz-A' },
        'k',
        NOW,
      ),
    ).resolves.toMatchObject({ reason: 'business_inactive' });
  });

  it('per-user cap: the 31st push in the hour becomes one summary, later ones drop', async () => {
    const q = queue();
    const d = new PushDispatchService(prisma(), config().svc, q);
    d.setCounterStore(counters({ 'u:biz-A:owner': 31, 'u:biz-A:mgr': 40 }));
    await d.fanOut({ event: 'daily_summary', businessId: 'biz-A' }, 'k', NOW);
    const jobs = q.addBulk.mock.calls[0][0];
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data.userId).toBe('owner');
    expect(jobs[0].data.content.kind).toBe('cap_summary');
  });

  it('per-business cap: over 1000/h stops the fan-out', async () => {
    const q = queue();
    const d = new PushDispatchService(prisma(), config().svc, q);
    d.setCounterStore(counters({ 'b:biz-A': 1001 }));
    await expect(
      d.fanOut({ event: 'daily_summary', businessId: 'biz-A' }, 'k', NOW),
    ).resolves.toMatchObject({
      status: 'skipped',
      reason: 'business_cap',
    });
    expect(q.addBulk).not.toHaveBeenCalled();
  });

  it('does nothing while push is off', async () => {
    const p = prisma();
    const d = new PushDispatchService(
      p,
      { ...config().svc, enabled: false },
      queue(),
    );
    await expect(
      d.fanOut({ event: 'daily_summary', businessId: 'biz-A' }, 'k', NOW),
    ).resolves.toMatchObject({
      reason: 'push_off',
    });
    expect(p.restaurant.findUnique).not.toHaveBeenCalled();
  });
});
