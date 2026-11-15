/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built Prisma mocks are untyped */
// Call staff from the table QR (restroiq-gaps-brief §2, WC-01/02): the real
// ServiceRequestService on a small in-memory prisma and a fake counter store.
// Threat model: a table QR is not a secret, so the gate is the table token,
// the device blocklist, the pause, the mute, the dedupe, the cooldown and the
// hourly caps; staff ids from the URL are always re-scoped to the business.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));

import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import {
  qrAbuseHash,
  setQrCounterStoreForTests,
  type QrCounterStore,
  type QrDevice,
} from 'src/lib/qr-abuse';
import {
  ServiceRequestService,
  parseStatusFilter,
} from './service-request.service';

type Row = Record<string, any>;

function matchValue(actual: unknown, cond: unknown): boolean {
  if (cond === null) return actual === null || actual === undefined;
  if (cond instanceof Date) return +(actual as Date) === +cond;
  if (typeof cond === 'object' && cond !== null) {
    const c = cond as Row;
    if ('in' in c) return (c.in as unknown[]).includes(actual);
    if ('notIn' in c) return !(c.notIn as unknown[]).includes(actual);
    if ('not' in c) return c.not === null ? actual != null : actual !== c.not;
    if ('gt' in c) return actual != null && +(actual as Date) > +c.gt;
    if ('gte' in c) return actual != null && +(actual as Date) >= +c.gte;
    if ('lt' in c) return actual != null && +(actual as Date) < +c.lt;
  }
  return actual === cond;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    return matchValue(row[k], v);
  });
}

let seq = 0;
const id = (p: string) => `${p}-${++seq}`;

function model(rows: Row[], opts: { uniqueLive?: boolean } = {}) {
  const pick = (r: Row, select?: Row) =>
    select
      ? Object.fromEntries(Object.keys(select).map((k) => [k, r[k]]))
      : { ...r };
  const sorted = (xs: Row[], orderBy?: Row) => {
    if (!orderBy) return xs;
    const [k, dir] = Object.entries(orderBy)[0];
    return [...xs].sort((a, b) =>
      dir === 'desc' ? +b[k] - +a[k] : +a[k] - +b[k],
    );
  };
  return {
    rows,
    findUnique: jest.fn(async ({ where, select }: Row) => {
      const r = rows.find((x) => matches(x, where));
      return r ? pick(r, select) : null;
    }),
    findFirst: jest.fn(async ({ where, select, orderBy }: Row = {}) => {
      const r = sorted(
        rows.filter((x) => matches(x, where)),
        orderBy,
      )[0];
      return r ? pick(r, select) : null;
    }),
    findMany: jest.fn(async ({ where, select, orderBy, take }: Row = {}) =>
      sorted(
        rows.filter((x) => matches(x, where)),
        orderBy,
      )
        .slice(0, take ?? 1000)
        .map((r) => pick(r, select)),
    ),
    count: jest.fn(
      async ({ where }: Row = {}) =>
        rows.filter((x) => matches(x, where)).length,
    ),
    create: jest.fn(async ({ data }: Row) => {
      if (
        opts.uniqueLive &&
        rows.some(
          (x) =>
            x.businessId === data.businessId &&
            x.tableId === data.tableId &&
            x.type === data.type &&
            ['open', 'acknowledged'].includes(x.status),
        )
      ) {
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      }
      const row = {
        id: id('sr'),
        createdAt: new Date(),
        acknowledgedAt: null,
        acknowledgedById: null,
        resolvedAt: null,
        resolvedById: null,
        closedAt: null,
        deviceHash: null,
        sessionId: null,
        ...data,
      };
      rows.push(row);
      return { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: Row) => {
      const hit = rows.filter((x) => matches(x, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
    upsert: jest.fn(async ({ where, create, update }: Row) => {
      const key = Object.values(where)[0] as Row;
      const r = rows.find((x) => matches(x, key));
      if (r) Object.assign(r, update);
      else rows.push({ id: id('row'), ...create });
      return r ?? create;
    }),
  };
}

const NOW = new Date('2026-10-12T12:00:00Z');
const DEVICE: QrDevice = { id: 'device-aaaaaaaaaaaaaaaa', minted: false };
const OTHER_DEVICE: QrDevice = { id: 'device-bbbbbbbbbbbbbbbb', minted: false };
const HASH = qrAbuseHash('device', DEVICE.id);

function setup(over: { settings?: Row; features?: string[] } = {}) {
  const restaurant = model([
    {
      id: 'r1',
      slug: 'spice',
      status: 'active',
      currency: 'INR',
      settings: {
        ordering: { selfOrderEnabled: true, ...(over.settings ?? {}) },
      },
      enabledFeatures: over.features ?? ['orders', 'tables', 'qr-ordering'],
    },
    {
      id: 'r2',
      slug: 'other',
      status: 'active',
      currency: 'INR',
      settings: {},
      enabledFeatures: ['qr-ordering'],
    },
  ]);
  const table = model([
    {
      id: 't1',
      businessId: 'r1',
      tableNumber: '4',
      displayName: 'T4',
      status: 'occupied',
      qrToken: 'tok-4',
      qrPausedAt: null,
      callsMutedUntil: null,
      currentSession: { startedAt: '2026-10-12T11:00:00.000Z' },
    },
    {
      id: 't9',
      businessId: 'r2',
      tableNumber: '4',
      displayName: 'T4',
      status: 'available',
      qrToken: 'tok-other',
      qrPausedAt: null,
      callsMutedUntil: null,
      currentSession: null,
    },
  ]);
  const serviceRequest = model([], { uniqueLive: true });
  const order = model([]);
  const qrBlock = model([]);
  const user = model([
    { id: 'u-asha', name: 'Asha' },
    { id: 'u-ravi', name: 'Ravi' },
  ]);
  const auditLog = model([]);
  const prisma: Row = {
    business: restaurant,
    table,
    serviceRequest,
    order,
    qrBlock,
    user,
    auditLog,
  };
  prisma.$transaction = jest.fn(async (fn: (tx: Row) => unknown) => fn(prisma));

  const counts = new Map<string, number>();
  const store: QrCounterStore = {
    get: jest.fn(async (k: string) => counts.get(k) ?? 0),
    incr: jest.fn(async (k: string) => {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k);
    }),
  };
  setQrCounterStoreForTests(store);

  const emit = jest.fn();
  const gateway = { server: { to: jest.fn(() => ({ emit })) } };
  const service = new ServiceRequestService(prisma as any, gateway as any);
  return { service, prisma, store, counts, emit, gateway };
}

const QR = { table: '4', t: 'tok-4' };

afterEach(() => setQrCounterStoreForTests(null));

describe('guest create', () => {
  it('creates an open call and tells the business room, without guest identifiers or money', async () => {
    const { service, emit, gateway } = setup();
    const res = await service.createFromGuest(
      'spice',
      { ...QR, type: 'waiter' },
      DEVICE,
      NOW,
    );
    expect(res.deduplicated).toBe(false);
    expect(res.request).toMatchObject({
      type: 'waiter',
      status: 'open',
      mine: true,
    });
    expect(gateway.server.to).toHaveBeenCalledWith('business:r1');
    const [event, payload] = emit.mock.calls[0];
    expect(event).toBe('service:requested');
    expect(payload).toEqual({
      id: res.request.id,
      tableId: 't1',
      tableLabel: 'T4',
      type: 'waiter',
      status: 'open',
      ackById: null,
      ackByName: null,
      createdAt: expect.any(String),
      acknowledgedAt: null,
    });
    expect(JSON.stringify(payload)).not.toContain(HASH);
  });

  it('stores only the device hash and the visit key', async () => {
    const { service, prisma } = setup();
    await service.createFromGuest(
      'spice',
      { ...QR, type: 'water' },
      DEVICE,
      NOW,
    );
    const row = prisma.serviceRequest.rows[0];
    expect(row.deviceHash).toBe(HASH);
    expect(JSON.stringify(row)).not.toContain(DEVICE.id);
    expect(row.sessionId).toBe('2026-10-12T11:00:00.000Z');
  });

  it('dedupes a repeat of a live call: same row, no second alert, no cap spent', async () => {
    const { service, emit, counts } = setup();
    const first = await service.createFromGuest(
      'spice',
      { ...QR, type: 'bill' },
      DEVICE,
      NOW,
    );
    const again = await service.createFromGuest(
      'spice',
      { ...QR, type: 'bill' },
      OTHER_DEVICE,
      NOW,
    );
    expect(again.deduplicated).toBe(true);
    expect(again.request.id).toBe(first.request.id);
    expect(again.request.mine).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
    // device + table, once
    expect(counts.get(`sr-dev:r1:${HASH}`)).toBe(1);
    expect(counts.get('sr-tbl:r1:t1')).toBe(1);
  });

  it('dedupes the race the partial unique index catches (P2002)', async () => {
    const { service, prisma } = setup();
    // The live check misses (the other tap hasn't committed), the insert collides.
    prisma.serviceRequest.rows.push({
      id: 'sr-winner',
      businessId: 'r1',
      tableId: 't1',
      type: 'waiter',
      status: 'open',
      deviceHash: 'someone',
      createdAt: NOW,
      acknowledgedAt: null,
    });
    prisma.serviceRequest.findFirst.mockResolvedValueOnce(null);
    const res = await service.createFromGuest(
      'spice',
      { ...QR, type: 'waiter' },
      DEVICE,
      NOW,
    );
    expect(res).toMatchObject({
      deduplicated: true,
      request: { id: 'sr-winner' },
    });
  });

  it('different types at one table are separate calls', async () => {
    const { service } = setup();
    const a = await service.createFromGuest(
      'spice',
      { ...QR, type: 'water' },
      DEVICE,
      NOW,
    );
    const b = await service.createFromGuest(
      'spice',
      { ...QR, type: 'bill' },
      DEVICE,
      NOW,
    );
    expect(a.request.id).not.toBe(b.request.id);
  });

  it('cooldown: the same type answered under a minute ago is 429 with retryAfter', async () => {
    const { service, prisma } = setup();
    prisma.serviceRequest.rows.push({
      id: 'sr-old',
      businessId: 'r1',
      tableId: 't1',
      type: 'water',
      status: 'resolved',
      closedAt: new Date(NOW.getTime() - 20_000),
      createdAt: new Date(NOW.getTime() - 300_000),
    });
    const err = await service
      .createFromGuest('spice', { ...QR, type: 'water' }, DEVICE, NOW)
      .catch((e: HttpException) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'SERVICE_REQUEST_COOLDOWN',
      retryAfter: 40,
    });
    // Another type, and the same type after the minute, are fine.
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'bill' }, DEVICE, NOW),
    ).resolves.toMatchObject({ deduplicated: false });
    await expect(
      service.createFromGuest(
        'spice',
        { ...QR, type: 'water' },
        DEVICE,
        new Date(NOW.getTime() + 41_000),
      ),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('an expired call cools down too; a cancelled one does not', async () => {
    const { service, prisma } = setup();
    prisma.serviceRequest.rows.push(
      {
        id: 'a',
        businessId: 'r1',
        tableId: 't1',
        type: 'waiter',
        status: 'expired',
        closedAt: NOW,
        createdAt: NOW,
      },
      {
        id: 'b',
        businessId: 'r1',
        tableId: 't1',
        type: 'bill',
        status: 'cancelled',
        closedAt: NOW,
        createdAt: NOW,
      },
    );
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_REQUEST_COOLDOWN' } });
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'bill' }, DEVICE, NOW),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('a muted table is 409 TABLE_CALLS_MUTED until the mute ends', async () => {
    const { service, prisma } = setup();
    prisma.table.rows[0].callsMutedUntil = new Date(NOW.getTime() + 60_000);
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'TABLE_CALLS_MUTED' } });
    await expect(
      service.createFromGuest(
        'spice',
        { ...QR, type: 'waiter' },
        DEVICE,
        new Date(NOW.getTime() + 61_000),
      ),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('a blocked device is 403 QR_ORDERING_BLOCKED', async () => {
    const { service, prisma } = setup();
    prisma.qrBlock.rows.push({
      businessId: 'r1',
      kind: 'device',
      valueHash: HASH,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    });
    const err = await service
      .createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'QR_ORDERING_BLOCKED' });
    expect(prisma.serviceRequest.rows).toHaveLength(0);
  });

  it('a block at another business does not apply here', async () => {
    const { service, prisma } = setup();
    prisma.qrBlock.rows.push({
      businessId: 'r2',
      kind: 'device',
      valueHash: HASH,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    });
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('a paused table is 409 TABLE_QR_PAUSED', async () => {
    const { service, prisma } = setup();
    prisma.table.rows[0].qrPausedAt = NOW;
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'TABLE_QR_PAUSED' } });
  });

  it.each([
    ['a wrong token', { table: '4', t: 'tok-old' }],
    ['no token', { table: '4' }],
    ['a table that does not exist', { table: '99', t: 'tok-4' }],
    ['another business’s token', { table: '4', t: 'tok-other' }],
    ['nothing at all', {}],
  ])('%s is 403 TABLE_QR_INVALID, nothing stored', async (_label, auth) => {
    const { service, prisma } = setup();
    const err = await service
      .createFromGuest('spice', { ...auth, type: 'waiter' } as any, DEVICE, NOW)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'TABLE_QR_INVALID' });
    expect(prisma.serviceRequest.rows).toHaveLength(0);
  });

  it('turned off (setting or feature) is 409 SERVICE_REQUESTS_OFF', async () => {
    const off = setup({ settings: { serviceRequestsEnabled: false } });
    await expect(
      off.service.createFromGuest(
        'spice',
        { ...QR, type: 'waiter' },
        DEVICE,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_REQUESTS_OFF' } });
    const noFeature = setup({ features: ['orders', 'tables'] });
    await expect(
      noFeature.service.createFromGuest(
        'spice',
        { ...QR, type: 'waiter' },
        DEVICE,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_REQUESTS_OFF' } });
  });

  it('on by default even when the stored settings predate the key', async () => {
    const { service } = setup({ settings: {} });
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('the seated gate applies when the business requires it', async () => {
    const { service, prisma } = setup({ settings: { qrRequireSeated: true } });
    prisma.table.rows[0].status = 'available';
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'TABLE_NOT_SEATED' } });
  });

  it('hourly caps: 10 per device, 20 per table → 429 SERVICE_REQUEST_LIMIT', async () => {
    const dev = setup();
    dev.counts.set(`sr-dev:r1:${HASH}`, 10);
    await expect(
      dev.service.createFromGuest(
        'spice',
        { ...QR, type: 'waiter' },
        DEVICE,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_REQUEST_LIMIT' } });
    const tbl = setup();
    tbl.counts.set('sr-tbl:r1:t1', 20);
    await expect(
      tbl.service.createFromGuest(
        'spice',
        { ...QR, type: 'waiter' },
        DEVICE,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_REQUEST_LIMIT' } });
  });

  it('a missing Redis allows (the caps fail open)', async () => {
    const { service } = setup();
    setQrCounterStoreForTests({
      get: async () => null,
      incr: async () => null,
    });
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'waiter' }, DEVICE, NOW),
    ).resolves.toMatchObject({ deduplicated: false });
  });

  it('a table-QR order’s tracking token opens the same table', async () => {
    const { service, prisma } = setup();
    prisma.order.rows.push({
      id: 'o1',
      businessId: 'r1',
      tableId: 't1',
      trackingToken: 'trk-1',
      orderSource: 'customer_qr',
      deletedAt: null,
      status: 'active',
      balanceDue: 540,
      qrDeviceHash: 'someone-else',
      createdAt: NOW,
    });
    const res = await service.createFromGuest(
      'spice',
      { trackingToken: 'trk-1', type: 'bill' },
      DEVICE,
      NOW,
    );
    expect(prisma.serviceRequest.rows[0].tableId).toBe('t1');
    expect(res.request.type).toBe('bill');
    // Another business's slug never resolves this business's token.
    await expect(
      service.createFromGuest(
        'other',
        { trackingToken: 'trk-1', type: 'bill' },
        DEVICE,
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'TABLE_QR_INVALID' } });
  });

  it('an online (non-table) or closed order’s token opens nothing', async () => {
    const { service, prisma } = setup();
    prisma.order.rows.push(
      {
        id: 'o2',
        businessId: 'r1',
        tableId: null,
        trackingToken: 'trk-online',
        orderSource: 'online',
        deletedAt: null,
        status: 'active',
      },
      {
        id: 'o3',
        businessId: 'r1',
        tableId: 't1',
        trackingToken: 'trk-done',
        orderSource: 'customer_qr',
        deletedAt: null,
        status: 'completed',
      },
    );
    for (const trackingToken of ['trk-online', 'trk-done']) {
      await expect(
        service.createFromGuest(
          'spice',
          { trackingToken, type: 'waiter' },
          DEVICE,
          NOW,
        ),
      ).rejects.toMatchObject({ response: { code: 'TABLE_QR_INVALID' } });
    }
  });
});

describe('guest list and cancel', () => {
  it('lists this table’s live calls only, with no staff names', async () => {
    const { service, prisma } = setup();
    const mine = await service.createFromGuest(
      'spice',
      { ...QR, type: 'waiter' },
      DEVICE,
      NOW,
    );
    prisma.serviceRequest.rows.push(
      {
        id: 'x1',
        businessId: 'r1',
        tableId: 't2',
        type: 'water',
        status: 'open',
        createdAt: NOW,
      },
      {
        id: 'x2',
        businessId: 'r2',
        tableId: 't9',
        type: 'water',
        status: 'open',
        createdAt: NOW,
      },
      {
        id: 'x3',
        businessId: 'r1',
        tableId: 't1',
        type: 'bill',
        status: 'resolved',
        createdAt: NOW,
      },
    );
    await service.acknowledge('r1', mine.request.id, 'u-asha', NOW);
    const res = await service.listForGuest('spice', QR, DEVICE, NOW);
    expect(res.enabled).toBe(true);
    expect(res.requests.map((r) => r.id)).toEqual([mine.request.id]);
    expect(res.requests[0]).toMatchObject({
      status: 'acknowledged',
      mine: true,
    });
    expect(JSON.stringify(res)).not.toContain('Asha');
    expect(res.pollMs).toBe(5000);
  });

  it('says enabled: false when calls are off, after checking the token', async () => {
    const { service } = setup({ settings: { serviceRequestsEnabled: false } });
    await expect(
      service.listForGuest('spice', QR, DEVICE, NOW),
    ).resolves.toMatchObject({
      enabled: false,
      requests: [],
      yourOrder: null, // CQ-22: computed with calls off too
    });
    await expect(
      service.listForGuest('spice', { table: '4', t: 'nope' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'TABLE_QR_INVALID' } });
  });

  it('shows the bill only for this device’s accepted order, and only with a live bill call', async () => {
    const { service, prisma } = setup();
    prisma.order.rows.push(
      {
        id: 'o-mine',
        businessId: 'r1',
        tableId: 't1',
        orderSource: 'customer_qr',
        deletedAt: null,
        trackingToken: 'trk-mine',
        status: 'active',
        balanceDue: 540,
        qrDeviceHash: HASH,
        createdAt: NOW,
      },
      {
        id: 'o-theirs',
        businessId: 'r1',
        tableId: 't1',
        orderSource: 'customer_qr',
        deletedAt: null,
        trackingToken: 'trk-theirs',
        status: 'active',
        balanceDue: 900,
        qrDeviceHash: 'other',
        createdAt: new Date(NOW.getTime() + 1),
      },
    );
    const first = await service.listForGuest('spice', QR, DEVICE, NOW);
    expect(first.bill).toBeNull();
    // CQ-22 (R-18): a re-scan links this phone to its own order, no call needed.
    expect(first.yourOrder).toMatchObject({ trackingToken: 'trk-mine' });
    await service.createFromGuest(
      'spice',
      { ...QR, type: 'bill' },
      DEVICE,
      NOW,
    );
    expect((await service.listForGuest('spice', QR, DEVICE, NOW)).bill).toEqual(
      {
        balanceDue: 540,
        currency: 'INR',
        trackingToken: 'trk-mine',
      },
    );
    // Another phone at the table sees the call but not this guest's bill.
    const other = await service.listForGuest('spice', QR, OTHER_DEVICE, NOW);
    expect([other.bill, other.yourOrder]).toEqual([null, null]);
  });

  it('no bill while the order still waits for staff to accept it', async () => {
    const { service, prisma } = setup();
    prisma.order.rows.push({
      id: 'o',
      businessId: 'r1',
      tableId: 't1',
      orderSource: 'customer_qr',
      deletedAt: null,
      trackingToken: 'trk',
      status: 'pending_approval',
      balanceDue: 540,
      qrDeviceHash: HASH,
      createdAt: NOW,
    });
    await service.createFromGuest(
      'spice',
      { ...QR, type: 'bill' },
      DEVICE,
      NOW,
    );
    const res = await service.listForGuest('spice', QR, DEVICE, NOW);
    expect(res.bill).toBeNull();
    // CQ-22: still linked as "your order", waiting for the staff.
    expect(res.yourOrder).toMatchObject({ awaitingApproval: true });
  });

  it('cancels this device’s own call and tells staff', async () => {
    const { service, emit } = setup();
    const { request } = await service.createFromGuest(
      'spice',
      { ...QR, type: 'water' },
      DEVICE,
      NOW,
    );
    const res = await service.cancelFromGuest(
      'spice',
      request.id,
      QR,
      DEVICE,
      NOW,
    );
    expect(res.request.status).toBe('cancelled');
    expect(emit).toHaveBeenLastCalledWith(
      'service:updated',
      expect.objectContaining({ status: 'cancelled' }),
    );
  });

  it('another device’s call, or another table’s, is a 404', async () => {
    const { service, prisma } = setup();
    const { request } = await service.createFromGuest(
      'spice',
      { ...QR, type: 'water' },
      DEVICE,
      NOW,
    );
    await expect(
      service.cancelFromGuest('spice', request.id, QR, OTHER_DEVICE, NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    prisma.serviceRequest.rows.push({
      id: 'x2',
      businessId: 'r2',
      tableId: 't9',
      type: 'water',
      status: 'open',
      deviceHash: HASH,
      createdAt: NOW,
    });
    await expect(
      service.cancelFromGuest('spice', 'x2', QR, DEVICE, NOW),
    ).rejects.toMatchObject({
      response: { code: 'SERVICE_REQUEST_NOT_FOUND' },
    });
    expect(
      prisma.serviceRequest.rows.find((r: Row) => r.id === 'x2').status,
    ).toBe('open');
  });
});

describe('staff', () => {
  async function withCall(type: 'waiter' | 'bill' | 'water' = 'waiter') {
    const s = setup();
    const { request } = await s.service.createFromGuest(
      'spice',
      { ...QR, type },
      DEVICE,
      NOW,
    );
    s.emit.mockClear();
    return { ...s, rid: request.id };
  }

  it('lists the floor’s live calls with table labels, oldest first, and muted tables', async () => {
    const { service, prisma, rid } = await withCall();
    prisma.table.rows[0].callsMutedUntil = new Date(NOW.getTime() + 60_000);
    prisma.serviceRequest.rows.push({
      id: 'x',
      businessId: 'r2',
      tableId: 't9',
      type: 'water',
      status: 'open',
      createdAt: NOW,
    });
    const res = await service.listForStaff('r1', ['open', 'acknowledged'], NOW);
    expect(res.requests.map((r) => r.id)).toEqual([rid]);
    expect(res.requests[0]).toMatchObject({
      tableLabel: 'T4',
      ackByName: null,
    });
    expect(res.mutedTables).toEqual([
      { tableId: 't1', until: expect.any(String) },
    ]);
    expect(JSON.stringify(res)).not.toContain(HASH);
  });

  it('On my way: the first tap wins, the second person gets ALREADY_TAKEN with the name', async () => {
    const { service, emit, rid } = await withCall();
    const first = await service.acknowledge('r1', rid, 'u-asha', NOW);
    expect(first.request).toMatchObject({
      status: 'acknowledged',
      ackByName: 'Asha',
      ackById: 'u-asha',
    });
    expect(emit).toHaveBeenCalledWith(
      'service:updated',
      expect.objectContaining({ ackByName: 'Asha' }),
    );
    // The same person again: a no-op.
    await expect(
      service.acknowledge('r1', rid, 'u-asha', NOW),
    ).resolves.toMatchObject({
      request: { ackByName: 'Asha' },
    });
    const err = await service
      .acknowledge('r1', rid, 'u-ravi', NOW)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SERVICE_REQUEST_ALREADY_TAKEN',
      details: { ackByName: 'Asha' },
    });
  });

  it('a call id from another business is 404, and is never touched', async () => {
    const { service, prisma } = setup();
    prisma.serviceRequest.rows.push({
      id: 'foreign',
      businessId: 'r2',
      tableId: 't9',
      type: 'water',
      status: 'open',
      createdAt: NOW,
    });
    for (const act of [
      () => service.acknowledge('r1', 'foreign', 'u-asha', NOW),
      () => service.resolve('r1', 'foreign', 'u-asha', NOW),
      () => service.markSpam('r1', 'foreign', 'u-asha', NOW),
    ]) {
      await expect(act()).rejects.toMatchObject({
        response: { code: 'SERVICE_REQUEST_NOT_FOUND' },
      });
    }
    expect(prisma.serviceRequest.rows[0].status).toBe('open');
    expect(prisma.qrBlock.rows).toHaveLength(0);
  });

  it('Done resolves from open or acknowledged; again is a no-op; cancelled is 409 CLOSED', async () => {
    const { service, prisma, rid, emit } = await withCall();
    await service.acknowledge('r1', rid, 'u-asha', NOW);
    const res = await service.resolve('r1', rid, 'u-ravi', NOW);
    expect(res.request.status).toBe('resolved');
    expect(prisma.serviceRequest.rows[0]).toMatchObject({
      resolvedById: 'u-ravi',
      closedAt: NOW,
    });
    emit.mockClear();
    await expect(
      service.resolve('r1', rid, 'u-ravi', NOW),
    ).resolves.toMatchObject({
      request: { status: 'resolved' },
    });
    expect(emit).not.toHaveBeenCalled();
    prisma.serviceRequest.rows[0].status = 'cancelled';
    await expect(
      service.resolve('r1', rid, 'u-ravi', NOW),
    ).rejects.toMatchObject({
      response: { code: 'SERVICE_REQUEST_CLOSED' },
    });
    await expect(
      service.acknowledge('r1', rid, 'u-ravi', NOW),
    ).rejects.toMatchObject({
      response: { code: 'SERVICE_REQUEST_CLOSED' },
    });
  });

  it('Mark as prank resolves the call and blocks the device for 30 days; the next call is refused', async () => {
    const { service, prisma, rid } = await withCall();
    const res = await service.markSpam('r1', rid, 'u-mgr', NOW);
    expect(res).toMatchObject({
      blocked: true,
      request: { status: 'resolved' },
    });
    expect(prisma.qrBlock.rows[0]).toMatchObject({
      businessId: 'r1',
      kind: 'device',
      valueHash: HASH,
      expiresAt: new Date(NOW.getTime() + 30 * 86_400_000),
    });
    expect(prisma.auditLog.rows[0]).toMatchObject({
      action: 'service_request.spam',
      resourceId: rid,
    });
    await expect(
      service.createFromGuest('spice', { ...QR, type: 'water' }, DEVICE, NOW),
    ).rejects.toMatchObject({ response: { code: 'QR_ORDERING_BLOCKED' } });
  });

  it('mute: 30 min on this business’s table, clears its live calls; a foreign table is 404', async () => {
    const { service, prisma, rid, emit } = await withCall();
    const res = await service.muteTable('r1', 't1', 30, 'u-mgr', NOW);
    expect(res.callsMutedUntil).toBe(
      new Date(NOW.getTime() + 30 * 60_000).toISOString(),
    );
    expect(
      prisma.serviceRequest.rows.find((r: Row) => r.id === rid).status,
    ).toBe('resolved');
    expect(emit).toHaveBeenCalledWith(
      'service:updated',
      expect.objectContaining({ id: rid, status: 'resolved' }),
    );
    await expect(
      service.muteTable('r1', 't9', 30, 'u-mgr', NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.table.rows[1].callsMutedUntil).toBeNull();
    await expect(
      service.unmuteTable('r1', 't9', 'u-mgr'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await service.unmuteTable('r1', 't1', 'u-mgr');
    expect(prisma.table.rows[0].callsMutedUntil).toBeNull();
  });
});

describe('sweep and bill auto-close', () => {
  it('expires calls open for 15 min and resolves ones acknowledged for 10 min', async () => {
    const { service, prisma, emit } = setup();
    const t = (ms: number) => new Date(NOW.getTime() - ms);
    prisma.serviceRequest.rows.push(
      {
        id: 'old-open',
        businessId: 'r1',
        tableId: 't1',
        type: 'waiter',
        status: 'open',
        createdAt: t(16 * 60_000),
      },
      {
        id: 'new-open',
        businessId: 'r1',
        tableId: 't1',
        type: 'water',
        status: 'open',
        createdAt: t(14 * 60_000),
      },
      {
        id: 'old-ack',
        businessId: 'r2',
        tableId: 't9',
        type: 'bill',
        status: 'acknowledged',
        createdAt: t(30 * 60_000),
        acknowledgedAt: t(11 * 60_000),
      },
      {
        id: 'new-ack',
        businessId: 'r1',
        tableId: 't1',
        type: 'bill',
        status: 'acknowledged',
        createdAt: t(12 * 60_000),
        acknowledgedAt: t(9 * 60_000),
      },
    );
    await expect(service.sweep(NOW)).resolves.toEqual({
      expired: 1,
      resolved: 1,
    });
    const status = (id: string) =>
      prisma.serviceRequest.rows.find((r: Row) => r.id === id).status;
    expect([
      status('old-open'),
      status('new-open'),
      status('old-ack'),
      status('new-ack'),
    ]).toEqual(['expired', 'open', 'resolved', 'acknowledged']);
    // Each business hears about its own rows only.
    const rooms = emit.mock.calls.map((c) => c[1].id);
    expect(rooms.sort()).toEqual(['old-ack', 'old-open']);
  });

  it('a staff tap that lands first wins over the sweep', async () => {
    const { service, prisma } = setup();
    prisma.serviceRequest.rows.push({
      id: 'race',
      businessId: 'r1',
      tableId: 't1',
      type: 'waiter',
      status: 'open',
      createdAt: new Date(NOW.getTime() - 20 * 60_000),
    });
    prisma.serviceRequest.updateMany.mockImplementationOnce(async () => ({
      count: 0,
    }));
    await expect(service.sweep(NOW)).resolves.toEqual({
      expired: 0,
      resolved: 0,
    });
  });

  it('a completed order closes the table’s live bill call, not other types or tables', async () => {
    const { service, prisma } = setup();
    prisma.serviceRequest.rows.push(
      {
        id: 'bill',
        businessId: 'r1',
        tableId: 't1',
        type: 'bill',
        status: 'acknowledged',
        createdAt: NOW,
      },
      {
        id: 'water',
        businessId: 'r1',
        tableId: 't1',
        type: 'water',
        status: 'open',
        createdAt: NOW,
      },
      {
        id: 'foreign',
        businessId: 'r2',
        tableId: 't1',
        type: 'bill',
        status: 'open',
        createdAt: NOW,
      },
    );
    await expect(service.resolveBillCalls('r1', 't1', NOW)).resolves.toBe(1);
    const status = (id: string) =>
      prisma.serviceRequest.rows.find((r: Row) => r.id === id).status;
    expect([status('bill'), status('water'), status('foreign')]).toEqual([
      'resolved',
      'open',
      'open',
    ]);
  });
});

describe('parseStatusFilter', () => {
  it('defaults to live, keeps known statuses, refuses nonsense', () => {
    expect(parseStatusFilter()).toEqual(['open', 'acknowledged']);
    expect(parseStatusFilter('expired, resolved,bogus')).toEqual([
      'expired',
      'resolved',
    ]);
    expect(() => parseStatusFilter('bogus')).toThrow();
  });
});
