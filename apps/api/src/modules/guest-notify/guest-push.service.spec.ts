/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Logger } from '@nestjs/common';
import { decryptField, isCiphertextEnvelope } from 'src/lib/crypto';
import { GuestPushService, guestPushAddressHash } from './guest-push.service';

/**
 * CX10 guest web push subscriptions. Proves the scope rules (an account row
 * only for the order's own signed-in guest, else the one order), every
 * refusal code, that the endpoint/keys are sealed with encryptField and the
 * raw endpoint is never stored or logged, the per-scope caps, and that a
 * removal names the scope it was proven for.
 */

const ENC_KEY = '0123456789abcdef'.repeat(4);
const ENV_KEYS = [
  'FIELD_ENCRYPTION_KEY',
  'FIELD_ENCRYPTION_KEYS',
  'NODE_ENV',
] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
  delete process.env.FIELD_ENCRYPTION_KEYS;
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const NOW = new Date('2026-10-22T08:00:00Z');
const ENDPOINT =
  'https://fcm.googleapis.com/fcm/send/abc123-secret-endpoint-value';
const P256 = 'BPkeyp256dh-value-xyz';
const AUTH = 'auth-secret-value';
const TOKEN = 'track-token-1';
const BIZ = 'biz-A';
const ORDER = 'order-1';
const GUEST = 'ec-owner';

const dto = (over: any = {}) => ({
  endpoint: ENDPOINT,
  keys: { p256dh: P256, auth: AUTH },
  locale: 'hi-IN',
  deviceLabel: 'Chrome on Android',
  ...over,
});

interface Opts {
  order?: any;
  businessStatus?: string;
  channelOn?: boolean;
  existing?: { id: string } | null;
  all?: { id: string }[];
  deleteCount?: number;
}

function makeMocks(o: Opts = {}) {
  const order =
    o.order === undefined
      ? {
          id: ORDER,
          restaurantId: BIZ,
          status: 'active',
          deletedAt: null,
          customerInfo: { name: 'Asha', endCustomerId: GUEST },
          actualCompletionTime: null,
          timestamps: {},
          updatedAt: NOW,
        }
      : o.order;
  const tx = {
    guestPushSubscription: {
      findFirst: jest.fn(async (..._a: any[]) => o.existing ?? null),
      create: jest.fn(async (..._a: any[]) => ({ id: 'sub-new' })),
      update: jest.fn(async ({ where }: any) => ({ id: where.id })),
      findMany: jest.fn(async (..._a: any[]) => o.all ?? [{ id: 'sub-new' }]),
      deleteMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
    },
  };
  const prisma = {
    order: { findUnique: jest.fn(async (..._a: any[]) => order) },
    restaurant: {
      findUnique: jest.fn(async (..._a: any[]) => ({
        status: o.businessStatus ?? 'active',
      })),
    },
    guestPushSubscription: {
      deleteMany: jest.fn(async (..._a: any[]) => ({
        count: o.deleteCount ?? 1,
      })),
      findMany: jest.fn(async (..._a: any[]) => []),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const push = {
    isChannelOn: jest.fn((..._a: any[]) => o.channelOn ?? true),
    config: { vapid: { publicKey: 'VAPID-PUB' } },
  };
  const service = new GuestPushService(prisma as any, push as any);
  return { service, prisma, tx, push };
}

async function rejectionOf(p: Promise<unknown>): Promise<any> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('GuestPushService.subscribe: scope', () => {
  it('a guest not signed in gets an order-scoped row (orderId + restaurantId, no account)', async () => {
    const { service, tx, prisma } = makeMocks();
    const res = await service.subscribe(
      dto({ trackingToken: TOKEN }),
      { endCustomerId: null },
      NOW,
    );
    expect(res).toEqual({ id: 'sub-new', scope: 'order' });
    expect(prisma.order.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { trackingToken: TOKEN } }),
    );
    const data = tx.guestPushSubscription.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      orderId: ORDER,
      restaurantId: BIZ,
      endCustomerId: null,
    });
    // the lookup for an existing row is scoped to that order and business
    expect(tx.guestPushSubscription.findFirst.mock.calls[0][0].where).toEqual({
      addressHash: guestPushAddressHash(ENDPOINT),
      orderId: ORDER,
      restaurantId: BIZ,
    });
    // the write landed inside the transaction, not on the top-level client
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("the order's own signed-in guest gets an account-scoped row", async () => {
    const { service, tx } = makeMocks();
    const res = await service.subscribe(
      dto({ trackingToken: TOKEN }),
      { endCustomerId: GUEST },
      NOW,
    );
    expect(res.scope).toBe('account');
    const data = tx.guestPushSubscription.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      endCustomerId: GUEST,
      orderId: null,
      restaurantId: null,
    });
  });

  it("a signed-in guest on someone else's order gets order scope, never their own account", async () => {
    const { service, tx } = makeMocks();
    const res = await service.subscribe(
      dto({ trackingToken: TOKEN }),
      { endCustomerId: 'ec-viewer' },
      NOW,
    );
    expect(res.scope).toBe('order');
    const data = tx.guestPushSubscription.create.mock.calls[0][0].data;
    expect(data.endCustomerId).toBeNull();
    expect(data.orderId).toBe(ORDER);
    expect(
      JSON.stringify(tx.guestPushSubscription.create.mock.calls),
    ).not.toContain('ec-viewer');
  });

  it('signed in with no token: account scope', async () => {
    const { service, tx, prisma } = makeMocks();
    const res = await service.subscribe(dto(), { endCustomerId: GUEST }, NOW);
    expect(res.scope).toBe('account');
    expect(prisma.order.findUnique).not.toHaveBeenCalled();
    expect(
      tx.guestPushSubscription.create.mock.calls[0][0].data.endCustomerId,
    ).toBe(GUEST);
  });
});

describe('GuestPushService.subscribe: refusals', () => {
  it('no token and no session → 400 GUEST_PUSH_SCOPE_REQUIRED', async () => {
    const { service, prisma } = makeMocks();
    const e = await rejectionOf(
      service.subscribe(dto(), { endCustomerId: null }, NOW),
    );
    expect(e.getStatus()).toBe(400);
    expect(e.getResponse().code).toBe('GUEST_PUSH_SCOPE_REQUIRED');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['completed', 'cancelled', 'refunded'])(
    'a %s order → 409 GUEST_PUSH_ORDER_CLOSED',
    async (status) => {
      const { service, prisma } = makeMocks({
        order: {
          id: ORDER,
          restaurantId: BIZ,
          status,
          deletedAt: null,
          customerInfo: {},
          actualCompletionTime: NOW,
          timestamps: {},
          updatedAt: NOW,
        },
      });
      const e = await rejectionOf(
        service.subscribe(
          dto({ trackingToken: TOKEN }),
          { endCustomerId: null },
          NOW,
        ),
      );
      expect(e.getStatus()).toBe(409);
      expect(e.getResponse().code).toBe('GUEST_PUSH_ORDER_CLOSED');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('unknown token → 404 GUEST_PUSH_NOT_FOUND', async () => {
    const { service, prisma } = makeMocks({ order: null });
    const e = await rejectionOf(
      service.subscribe(
        dto({ trackingToken: 'nope' }),
        { endCustomerId: GUEST },
        NOW,
      ),
    );
    expect(e.getStatus()).toBe(404);
    expect(e.getResponse().code).toBe('GUEST_PUSH_NOT_FOUND');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a deleted order → 404 too', async () => {
    const { service } = makeMocks({
      order: {
        id: ORDER,
        restaurantId: BIZ,
        status: 'active',
        deletedAt: NOW,
        customerInfo: {},
        timestamps: {},
        updatedAt: NOW,
      },
    });
    const e = await rejectionOf(
      service.subscribe(
        dto({ trackingToken: TOKEN }),
        { endCustomerId: null },
        NOW,
      ),
    );
    expect(e.getResponse().code).toBe('GUEST_PUSH_NOT_FOUND');
  });

  it('a suspended business refuses', async () => {
    const { service, prisma } = makeMocks({ businessStatus: 'suspended' });
    const e = await rejectionOf(
      service.subscribe(
        dto({ trackingToken: TOKEN }),
        { endCustomerId: null },
        NOW,
      ),
    );
    expect(e.getStatus()).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('push channel off → 503 GUEST_PUSH_UNAVAILABLE', async () => {
    const { service, prisma } = makeMocks({ channelOn: false });
    const e = await rejectionOf(
      service.subscribe(
        dto({ trackingToken: TOKEN }),
        { endCustomerId: GUEST },
        NOW,
      ),
    );
    expect(e.getStatus()).toBe(503);
    expect(e.getResponse().code).toBe('GUEST_PUSH_UNAVAILABLE');
    expect(prisma.order.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    'https://evil.example/x',
    'http://fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com.evil.example/x',
  ])(
    'non-allow-listed endpoint %s → 400 PUSH_ENDPOINT_NOT_ALLOWED',
    async (endpoint) => {
      const { service, prisma } = makeMocks();
      const e = await rejectionOf(
        service.subscribe(dto({ endpoint }), { endCustomerId: GUEST }, NOW),
      );
      expect(e.getStatus()).toBe(400);
      expect(e.getResponse().code).toBe('PUSH_ENDPOINT_NOT_ALLOWED');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
});

describe('GuestPushService.subscribe: sealing and logs', () => {
  it('stores endpoint, p256dh and auth as encryptField envelopes; the raw endpoint is never written', async () => {
    const { service, tx } = makeMocks();
    await service.subscribe(
      dto({ trackingToken: TOKEN }),
      { endCustomerId: null },
      NOW,
    );
    const data = tx.guestPushSubscription.create.mock.calls[0][0].data;
    for (const [field, plain] of [
      ['endpoint', ENDPOINT],
      ['p256dh', P256],
      ['auth', AUTH],
    ] as const) {
      expect(isCiphertextEnvelope(data[field])).toBe(true);
      expect(data[field]).not.toContain(plain);
      expect(decryptField(data[field])).toBe(plain);
    }
    expect(data.addressHash).toBe(guestPushAddressHash(ENDPOINT));
    expect(data.locale).toBe('hi');
    expect(JSON.stringify(data)).not.toContain(ENDPOINT);
    expect(JSON.stringify(data)).not.toContain('abc123-secret');
  });

  it('a repeat subscribe updates the existing row with re-sealed values, never the raw endpoint', async () => {
    const { service, tx } = makeMocks({
      existing: { id: 'sub-old' },
      all: [{ id: 'sub-old' }],
    });
    const res = await service.subscribe(dto(), { endCustomerId: GUEST }, NOW);
    expect(res.id).toBe('sub-old');
    expect(tx.guestPushSubscription.create).not.toHaveBeenCalled();
    const call = tx.guestPushSubscription.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'sub-old' });
    expect(isCiphertextEnvelope(call.data.endpoint)).toBe(true);
    expect(call.data).toMatchObject({ failureCount: 0, lastUsedAt: NOW });
    expect(JSON.stringify(call.data)).not.toContain(ENDPOINT);
  });

  it('a refresh never re-creates a row removed elsewhere (404, nothing written)', async () => {
    const { service, tx } = makeMocks({ existing: null });
    const err = await rejectionOf(
      service.subscribe(dto({ refresh: true }), { endCustomerId: GUEST }, NOW),
    );
    expect(err.getStatus()).toBe(404);
    expect(err.getResponse()).toMatchObject({ code: 'GUEST_PUSH_NOT_FOUND' });
    expect(tx.guestPushSubscription.create).not.toHaveBeenCalled();
    expect(tx.guestPushSubscription.update).not.toHaveBeenCalled();
  });

  it('a refresh of a live row updates it', async () => {
    const { service, tx } = makeMocks({ existing: { id: 'sub-old' }, all: [{ id: 'sub-old' }] });
    const res = await service.subscribe(dto({ refresh: true }), { endCustomerId: GUEST }, NOW);
    expect(res.id).toBe('sub-old');
    expect(tx.guestPushSubscription.update).toHaveBeenCalledTimes(1);
  });

  it('the push endpoint is never logged on subscribe or remove', async () => {
    const methods = ['log', 'warn', 'error', 'debug', 'verbose'] as const;
    const spies = methods.map((m) =>
      jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
    );
    const staticSpies = methods.map((m) =>
      jest.spyOn(Logger, m).mockImplementation(() => undefined),
    );
    try {
      const { service } = makeMocks();
      await service.subscribe(
        dto({ trackingToken: TOKEN }),
        { endCustomerId: null },
        NOW,
      );
      await service.subscribe(dto(), { endCustomerId: GUEST }, NOW);
      await service.remove(
        'sub-new',
        { endCustomerId: GUEST, trackingToken: TOKEN },
        NOW,
      );
      const all = [...spies, ...staticSpies].flatMap((s) => s.mock.calls);
      expect(all.length).toBeGreaterThan(0); // it did log (the id), just never the address
      const text = JSON.stringify(all);
      expect(text).not.toContain(ENDPOINT);
      expect(text).not.toContain('abc123-secret');
      expect(text).not.toContain(P256);
      expect(text).not.toContain(AUTH);
    } finally {
      [...spies, ...staticSpies].forEach((s) => s.mockRestore());
    }
  });
});

describe('GuestPushService.subscribe: caps', () => {
  it('account cap 10: the least recently used extras are deleted, scoped by endCustomerId', async () => {
    // findMany is ordered lastUsedAt desc; the saved row is among them.
    const all = [
      { id: 'sub-new' },
      ...Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}` })),
    ];
    const { service, tx } = makeMocks({ all });
    await service.subscribe(dto(), { endCustomerId: GUEST }, NOW);
    const fm = tx.guestPushSubscription.findMany.mock.calls[0][0];
    expect(fm.where).toEqual({ endCustomerId: GUEST });
    expect(fm.orderBy).toEqual([{ lastUsedAt: 'desc' }, { createdAt: 'desc' }]);
    const del = tx.guestPushSubscription.deleteMany.mock.calls[0][0];
    // 13 rows, keep 10 (the saved one + 9 most recent): old-9, old-10, old-11 go
    expect(del.where).toEqual({
      endCustomerId: GUEST,
      id: { in: ['old-9', 'old-10', 'old-11'] },
    });
  });

  it('exactly at the account cap: nothing is evicted', async () => {
    const all = [
      { id: 'sub-new' },
      ...Array.from({ length: 9 }, (_, i) => ({ id: `old-${i}` })),
    ];
    const { service, tx } = makeMocks({ all });
    await service.subscribe(dto(), { endCustomerId: GUEST }, NOW);
    expect(tx.guestPushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('order cap 5: extras deleted, scoped by orderId + restaurantId', async () => {
    const all = [
      { id: 'o-0' },
      { id: 'sub-new' },
      { id: 'o-1' },
      { id: 'o-2' },
      { id: 'o-3' },
      { id: 'o-4' },
      { id: 'o-5' },
    ];
    const { service, tx } = makeMocks({ all });
    await service.subscribe(
      dto({ trackingToken: TOKEN }),
      { endCustomerId: null },
      NOW,
    );
    const del = tx.guestPushSubscription.deleteMany.mock.calls[0][0];
    // keep sub-new + 4 most recent others (o-0..o-3); o-4, o-5 go
    expect(del.where).toEqual({
      orderId: ORDER,
      restaurantId: BIZ,
      id: { in: ['o-4', 'o-5'] },
    });
  });
});

describe('GuestPushService.remove', () => {
  it('the owning account can remove (where names the account)', async () => {
    const { service, prisma } = makeMocks();
    await expect(
      service.remove('sub-1', { endCustomerId: GUEST }, NOW),
    ).resolves.toEqual({ removed: true });
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', OR: [{ endCustomerId: GUEST }] },
    });
  });

  it("the link holder can remove an order-scoped row (where names the token's order and business)", async () => {
    const { service, prisma } = makeMocks();
    await service.remove(
      'sub-1',
      { endCustomerId: null, trackingToken: TOKEN },
      NOW,
    );
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', OR: [{ orderId: ORDER, restaurantId: BIZ }] },
    });
  });

  it('anyone else gets 404: a proven scope that owns no such row', async () => {
    const { service, prisma } = makeMocks({ deleteCount: 0 });
    const e = await rejectionOf(
      service.remove('sub-1', { endCustomerId: 'ec-stranger' }, NOW),
    );
    expect(e.getStatus()).toBe(404);
    expect(e.getResponse().code).toBe('GUEST_PUSH_NOT_FOUND');
    expect(
      prisma.guestPushSubscription.deleteMany.mock.calls[0][0].where.OR,
    ).toEqual([{ endCustomerId: 'ec-stranger' }]);
  });

  it('no proof at all (and a bad token) → 404 without touching the table', async () => {
    const { service, prisma } = makeMocks({ order: null });
    const e = await rejectionOf(
      service.remove(
        'sub-1',
        { endCustomerId: null, trackingToken: 'bad' },
        NOW,
      ),
    );
    expect(e.getStatus()).toBe(404);
    expect(prisma.guestPushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('removeDevice is keyed by the account id', async () => {
    const { service, prisma } = makeMocks({ deleteCount: 0 });
    const e = await rejectionOf(service.removeDevice(GUEST, 'sub-x'));
    expect(e.getStatus()).toBe(404);
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-x', endCustomerId: GUEST },
    });
  });

  it('devices lists only the account rows, no address', async () => {
    const { service, prisma } = makeMocks();
    prisma.guestPushSubscription.findMany.mockResolvedValueOnce([
      { id: 's1', deviceLabel: 'Firefox', createdAt: NOW, lastUsedAt: NOW },
    ] as any);
    await expect(service.devices(GUEST)).resolves.toEqual([
      {
        id: 's1',
        deviceLabel: 'Firefox',
        createdAt: NOW.toISOString(),
        lastUsedAt: NOW.toISOString(),
      },
    ]);
    const call = prisma.guestPushSubscription.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ endCustomerId: GUEST });
    expect(call.select.endpoint).toBeUndefined();
  });
});

describe('GuestPushService.config', () => {
  it('hides the VAPID key when the channel is off', () => {
    expect(makeMocks({ channelOn: false }).service.config()).toEqual({
      enabled: false,
      vapidPublicKey: null,
    });
    expect(makeMocks().service.config()).toEqual({
      enabled: true,
      vapidPublicKey: 'VAPID-PUB',
    });
  });
});
