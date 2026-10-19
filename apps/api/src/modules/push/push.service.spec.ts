/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { decryptField, isCiphertextEnvelope } from 'src/lib/crypto';
import {
  PushService,
  pushAddressHash,
  type PushBusinessScope,
} from './push.service';

const KEY = 'a'.repeat(64);
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/endpoint-abc';
const TOKEN = 'fcm-token:APA91b' + 'y'.repeat(140);

function pushConfig(channels = { webpush: true, fcm: true, apns: false }) {
  return {
    enabled: true,
    config: { vapid: { publicKey: 'BPub' } },
    channels: () => channels,
    isChannelOn: (c: 'webpush' | 'fcm' | 'apns') => channels[c],
  } as any;
}

function makePrisma() {
  const rows = new Map<string, any>();
  const prefs: any[] = [];
  let seq = 0;
  const prisma: any = {
    rows,
    prefs,
    pushSubscription: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.addressHash)
          return (
            [...rows.values()].find(
              (r) => r.addressHash === where.addressHash,
            ) ?? null
          );
        return rows.get(where.id) ?? null;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => ({
        ...rows.get(where.id),
        businesses: [],
      })),
      findFirst: jest.fn(async ({ where }: any) => {
        const r = rows.get(where.id);
        return r && r.userId === where.userId ? { ...r, businesses: [] } : null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        [...rows.values()].filter((r) => r.userId === where.userId),
      ),
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: `sub-${++seq}`,
          createdAt: new Date(2026, 9, seq),
          lastSuccessAt: null,
          ...data,
        };
        rows.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...rows.get(where.id), ...data };
        rows.set(where.id, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = rows.get(where.id);
        if (!row || (where.userId && row.userId !== where.userId))
          return { count: 0 };
        rows.set(where.id, { ...row, ...data });
        return { count: 1 };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        let count = 0;
        for (const [id, r] of rows) {
          if (r.userId !== where.userId) continue;
          if (
            where.id?.in
              ? where.id.in.includes(id)
              : where.id
                ? where.id === id
                : where.addressHash?.in?.includes(r.addressHash)
          ) {
            rows.delete(id);
            count++;
          }
        }
        return { count };
      }),
    },
    pushSubscriptionBusiness: {
      deleteMany: jest.fn(async () => ({ count: 1 })),
      findFirst: jest.fn(async () => null),
      upsert: jest.fn(async ({ create }: any) => ({ ...create })),
    },
    restaurant: {
      findUnique: jest.fn(async () => ({ timezone: 'Asia/Kolkata' })),
    },
    user: {
      findUnique: jest.fn(async () => ({ preferences: {} })),
    },
  };
  prisma.$transaction = jest.fn(async (cb: any) => cb(prisma));
  return prisma;
}

const queue = () => ({ add: jest.fn(async () => ({})) }) as any;

const webDto = {
  channel: 'webpush' as const,
  endpoint: ENDPOINT,
  keys: { p256dh: 'p'.repeat(87), auth: 'secret-auth-1234' },
  deviceLabel: 'Pixel 8 · Chrome',
  platform: 'android' as const,
  browser: 'chrome' as const,
  standalone: true,
};
const fcmDto = {
  channel: 'fcm' as const,
  token: TOKEN,
  deviceLabel: 'Luna on Pixel Tablet',
  platform: 'android' as const,
  appVersion: '0.1.0',
  deviceId: '11111111-1111-4111-8111-111111111111',
};

describe('PushService subscriptions', () => {
  const env = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = KEY;
  });
  afterAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = env;
  });

  it('encrypts the endpoint, auth secret and native token at rest (D-B12); p256dh stays plain', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    await svc.upsert('u1', webDto, null);
    await svc.upsert('u1', fcmDto, 'dev-1');
    const [web, fcm] = [...prisma.rows.values()];
    expect(isCiphertextEnvelope(web.endpoint)).toBe(true);
    expect(web.endpoint).not.toContain('fcm.googleapis.com');
    expect(decryptField(web.endpoint)).toBe(ENDPOINT);
    expect(isCiphertextEnvelope(web.auth)).toBe(true);
    expect(web.p256dh).toBe(webDto.keys.p256dh);
    expect(isCiphertextEnvelope(fcm.tokenCiphertext)).toBe(true);
    expect(decryptField(fcm.tokenCiphertext)).toBe(TOKEN);
    expect(fcm.addressHash).toBe(pushAddressHash(`fcm:${TOKEN}`));
    expect(JSON.stringify([...prisma.rows.values()])).not.toContain(TOKEN);
  });

  it('never returns the endpoint, token or keys', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const dto = await svc.upsert('u1', fcmDto, 'dev-1');
    const text = JSON.stringify(dto);
    expect(text).not.toContain(TOKEN);
    expect(dto).not.toHaveProperty('tokenCiphertext');
    expect(dto).not.toHaveProperty('endpoint');
    expect(dto).not.toHaveProperty('auth');
  });

  it('links a native subscription to the device that signed the request, not a body value', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    await svc.upsert('u1', fcmDto, 'signed-device');
    expect([...prisma.rows.values()][0].deviceId).toBe('signed-device');
    const unsigned = makePrisma();
    await new PushService(unsigned, pushConfig(), queue()).upsert(
      'u1',
      fcmDto,
      null,
    );
    expect([...unsigned.rows.values()][0].deviceId).toBeNull();
  });

  it('transfers an address another user registered, dropping their businesses', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const first = await svc.upsert('u-old', fcmDto, null);
    const second = await svc.upsert('u-new', fcmDto, null);
    expect(second.id).toBe(first.id);
    expect(prisma.rows.get(first.id).userId).toBe('u-new');
    expect(prisma.pushSubscriptionBusiness.deleteMany).toHaveBeenCalledWith({
      where: { subscriptionId: first.id },
    });
  });

  it('moves the caller’s row to a rotated endpoint (previousEndpoint), keeping its businesses', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const first = await svc.upsert('u1', webDto, null);
    const NEXT = 'https://fcm.googleapis.com/fcm/send/endpoint-rotated';
    const moved = await svc.upsert(
      'u1',
      { ...webDto, endpoint: NEXT, previousEndpoint: ENDPOINT },
      null,
    );
    expect(moved.id).toBe(first.id);
    expect(prisma.rows.size).toBe(1);
    const row = prisma.rows.get(first.id);
    expect(row.addressHash).toBe(pushAddressHash(`webpush:${NEXT}`));
    expect(decryptField(row.endpoint)).toBe(NEXT);
    // Same owner: no transfer, so the per-business rows stay.
    expect(prisma.pushSubscriptionBusiness.deleteMany).not.toHaveBeenCalled();
  });

  it('never moves another user’s row through previousEndpoint', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const theirs = await svc.upsert('u-other', webDto, null);
    const NEXT = 'https://fcm.googleapis.com/fcm/send/endpoint-mine';
    const mine = await svc.upsert(
      'u1',
      { ...webDto, endpoint: NEXT, previousEndpoint: ENDPOINT },
      null,
    );
    expect(mine.id).not.toBe(theirs.id);
    expect(prisma.rows.get(theirs.id).userId).toBe('u-other');
    expect(prisma.rows.get(theirs.id).addressHash).toBe(
      pushAddressHash(`webpush:${ENDPOINT}`),
    );
  });

  it('drops the old row when the rotated endpoint is already registered', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const NEXT = 'https://fcm.googleapis.com/fcm/send/endpoint-two';
    const old = await svc.upsert('u1', webDto, null);
    const current = await svc.upsert('u1', { ...webDto, endpoint: NEXT }, null);
    const saved = await svc.upsert(
      'u1',
      { ...webDto, endpoint: NEXT, previousEndpoint: ENDPOINT },
      null,
    );
    expect(saved.id).toBe(current.id);
    expect(prisma.rows.has(old.id)).toBe(false);
  });

  it('keeps at most 10 per user, evicting the least recently reached', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    for (let i = 0; i < 11; i++) {
      await svc.upsert('u1', { ...fcmDto, token: `${TOKEN}${i}` }, null);
    }
    expect(
      [...prisma.rows.values()].filter((r) => r.userId === 'u1'),
    ).toHaveLength(10);
    expect(prisma.rows.has('sub-1')).toBe(false);
  });

  it('refuses a Web Push endpoint off the allow-list (SSRF)', async () => {
    const svc = new PushService(makePrisma(), pushConfig(), queue());
    await expect(
      svc.upsert(
        'u1',
        { ...webDto, endpoint: 'https://169.254.169.254/latest' },
        null,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PUSH_ENDPOINT_NOT_ALLOWED' },
    });
  });

  it('503 PUSH_CHANNEL_UNAVAILABLE for a channel without credentials', async () => {
    const svc = new PushService(
      makePrisma(),
      pushConfig({ webpush: false, fcm: false, apns: false }),
      queue(),
    );
    await expect(svc.upsert('u1', fcmDto, null)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("another user's subscription answers 404 (rename, remove, test)", async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const mine = await svc.upsert('u1', fcmDto, null);
    await expect(svc.rename('u2', mine.id, 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.remove('u2', mine.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.test('u2', mine.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.rows.has(mine.id)).toBe(true);
  });

  it('removes by address only among the caller’s rows', async () => {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    await svc.upsert('u1', fcmDto, null);
    await svc.removeByAddress('u2', { token: TOKEN });
    expect(prisma.rows.size).toBe(1);
    await svc.removeByAddress('u1', { token: TOKEN });
    expect(prisma.rows.size).toBe(0);
  });

  it('queues a test push with no business data', async () => {
    const prisma = makePrisma();
    const q = queue();
    const svc = new PushService(prisma, pushConfig(), q);
    const mine = await svc.upsert('u1', fcmDto, null);
    await expect(svc.test('u1', mine.id)).resolves.toEqual({ queued: true });
    const [, data] = q.add.mock.calls[0];
    expect(data).toMatchObject({
      subscriptionId: mine.id,
      userId: 'u1',
      businessId: null,
    });
    expect(data.content.kind).toBe('test');
  });
});

describe('PushService business prefs', () => {
  const staff: PushBusinessScope = {
    businessId: 'biz-A',
    userId: 'u1',
    role: USER_ROLES.STAFF,
    enabledFeatures: ['qr-ordering', 'inventory'],
  };

  async function withSub() {
    const prisma = makePrisma();
    const svc = new PushService(prisma, pushConfig(), queue());
    const sub = await svc.upsert('u1', fcmDto, null);
    return { prisma, svc, sub };
  }

  it('offers STAFF only floor events, never stock variance or the daily summary', () => {
    const offered = PushService.offeredEvents(USER_ROLES.STAFF, [
      'qr-ordering',
      'inventory',
    ]);
    expect(offered).toEqual(['qr_waiting', 'order_ready', 'waiter_call']);
    expect(
      PushService.offeredEvents(USER_ROLES.ACCOUNTANT, ['inventory']),
    ).toEqual([]);
  });

  it('hides events whose feature is off and events nothing produces yet', () => {
    const owner = PushService.offeredEvents(USER_ROLES.RESTAURANT_OWNER, []);
    expect(owner).not.toContain('qr_waiting');
    expect(owner).not.toContain('count_variance');
    // OFF-07 produces E9 now (offline discounts outside the device limits).
    expect(owner).toContain('device_attention');
    expect(owner).toContain('daily_summary');
    // BE-NAT-01 (NAT-08) produces E8 now.
    expect(owner).toContain('approval_request');
  });

  it('400 PUSH_EVENT_NOT_ALLOWED when STAFF asks for E4 or E7', async () => {
    const { svc, sub } = await withSub();
    for (const key of ['count_variance', 'daily_summary', 'nope']) {
      await expect(
        svc.putPrefs(staff, sub.id, {
          enabled: true,
          events: { [key]: true } as any,
        }),
      ).rejects.toMatchObject({
        response: { code: 'PUSH_EVENT_NOT_ALLOWED' },
      });
    }
  });

  it('writes prefs scoped by restaurantId and the subscription owner', async () => {
    const { prisma, svc, sub } = await withSub();
    const out = await svc.putPrefs(staff, sub.id, {
      enabled: true,
      events: { qr_waiting: false },
      quietStart: '22:00',
      quietEnd: '07:00',
    });
    expect(prisma.pushSubscriptionBusiness.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          subscriptionId_restaurantId: {
            subscriptionId: sub.id,
            restaurantId: 'biz-A',
          },
        },
      }),
    );
    expect(out.timezone).toBe('Asia/Kolkata');
    expect(out.events.find((e) => e.key === 'qr_waiting')).toMatchObject({
      enabled: false,
      default: true,
    });
  });

  it('reads and deletes prefs filtered by business and user (tenant scoping)', async () => {
    const { prisma, svc, sub } = await withSub();
    await svc.getPrefs(staff, sub.id);
    expect(prisma.pushSubscriptionBusiness.findFirst).toHaveBeenCalledWith({
      where: {
        subscriptionId: sub.id,
        restaurantId: 'biz-A',
        subscription: { userId: 'u1' },
      },
    });
    await svc.deletePrefs(staff, sub.id);
    expect(prisma.pushSubscriptionBusiness.deleteMany).toHaveBeenLastCalledWith(
      {
        where: {
          subscriptionId: sub.id,
          restaurantId: 'biz-A',
          subscription: { userId: 'u1' },
        },
      },
    );
  });

  it("another user's subscription id is a 404 on the business routes too", async () => {
    const { svc, sub } = await withSub();
    const other = { ...staff, userId: 'u2' };
    await expect(svc.getPrefs(other, sub.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      svc.putPrefs(other, sub.id, { enabled: true, events: {} }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('M2: a shared till paired to another business refuses this business; its own business is fine', async () => {
    const { prisma, svc, sub } = await withSub();
    prisma.rows.get(sub.id).device = {
      kind: 'shared',
      restaurantId: 'biz-X',
      revokedAt: null,
    };
    await expect(
      svc.putPrefs(staff, sub.id, { enabled: true, events: {} }),
    ).rejects.toMatchObject({
      response: { code: 'PUSH_DEVICE_NOT_ALLOWED' },
    });
    expect(prisma.pushSubscriptionBusiness.upsert).not.toHaveBeenCalled();
    prisma.rows.get(sub.id).device = {
      kind: 'shared',
      restaurantId: 'biz-A',
      revokedAt: null,
    };
    await expect(
      svc.putPrefs(staff, sub.id, { enabled: true, events: {} }),
    ).resolves.toMatchObject({
      businessId: 'biz-A',
    });
  });

  it('M3: a revoked device takes no prefs; a personal phone takes any business', async () => {
    const { prisma, svc, sub } = await withSub();
    prisma.rows.get(sub.id).device = {
      kind: 'personal',
      restaurantId: null,
      revokedAt: new Date(),
    };
    await expect(
      svc.putPrefs(staff, sub.id, { enabled: true, events: {} }),
    ).rejects.toMatchObject({
      response: { code: 'PUSH_DEVICE_NOT_ALLOWED' },
    });
    prisma.rows.get(sub.id).device = {
      kind: 'personal',
      restaurantId: null,
      revokedAt: null,
    };
    await expect(
      svc.putPrefs(staff, sub.id, { enabled: true, events: {} }),
    ).resolves.toBeDefined();
  });

  it('quiet hours need both ends', async () => {
    const { svc, sub } = await withSub();
    await expect(
      svc.putPrefs(staff, sub.id, {
        enabled: true,
        events: {},
        quietStart: '22:00',
        quietEnd: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PushService.listAlerts (Owner home, NAT-08)', () => {
  it('reads only this business, pushes, the last 7 days, and rows listing the caller', async () => {
    const now = new Date('2026-10-14T08:00:00Z');
    const findMany = jest.fn(async () => [
      {
        id: 'log-1',
        subject: 'Approval requested',
        body: 'A till at Spice Route is waiting for your approval.',
        metadata: {
          event: 'approval_request',
          userIds: ['u-owner'],
          path: '/restaurant/spice-route/owner?approval=mar-1',
        },
        createdAt: now,
      },
      {
        id: 'log-2',
        subject: 'x',
        body: 'x',
        metadata: { event: 'not_an_event', userIds: ['u-owner'] },
        createdAt: now,
      },
      {
        id: 'log-3',
        subject: null,
        body: 'Spice Route',
        metadata: { event: 'daily_summary', path: '//evil.example/x' },
        createdAt: now,
      },
    ]);
    const svc = new PushService(
      { notificationLog: { findMany } } as any,
      pushConfig(),
      queue(),
    );
    const out = await svc.listAlerts('biz-1', 'u-owner', now);
    const arg = (findMany.mock.calls[0] as any[])[0];
    expect(arg.where).toEqual({
      restaurantId: 'biz-1',
      type: 'push',
      createdAt: { gte: new Date('2026-10-07T08:00:00Z') },
      metadata: { path: ['userIds'], array_contains: ['u-owner'] },
    });
    expect(out.since).toEqual(new Date('2026-10-07T08:00:00Z'));
    expect(out.alerts).toEqual([
      {
        id: 'log-1',
        event: 'approval_request',
        eventId: 'E8',
        title: 'Approval requested',
        body: 'A till at Spice Route is waiting for your approval.',
        path: '/restaurant/spice-route/owner?approval=mar-1',
        createdAt: now,
      },
      {
        id: 'log-3',
        event: 'daily_summary',
        eventId: 'E7',
        title: "Yesterday's summary",
        body: 'Spice Route',
        // A path that isn't ours is dropped, never linked.
        path: null,
        createdAt: now,
      },
    ]);
  });
});
