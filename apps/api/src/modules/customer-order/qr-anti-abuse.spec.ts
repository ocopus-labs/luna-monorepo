import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
// BND-3b: the services import these barrels; keep them to the names used.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/modules/payment', () =>
  require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
);
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// QR anti-abuse at place and on the QR info route (BE-OO-25..28, -30), with
// the real CustomerOrderService on a small in-memory prisma and a fake
// counter store. Threat model: a table QR is not a secret and a location can
// be faked, so: seated gate, optional table PIN, limits, staff hints.
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/lib/crypto', () => ({
  // The real guest-contact sealing (compliance PR-2).
  ...jest.requireActual('src/lib/crypto/contact-seal'),
  buildEncryptedCustomerPii: () => ({ phone: 'enc' }),
  customerPhoneIndex: () => 'idx',
  // The real find-or-create (E.164 + index lookup, P2002 re-read): it only
  // touches `db.customer`, which these fakes provide.
  findOrCreateCustomerByPhone: jest.requireActual('src/lib/crypto/customer-pii')
    .findOrCreateCustomerByPhone,
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: jest.requireActual('src/lib/common/utils/phone.util')
    .normalizePhone,
}));

import { Logger } from '@nestjs/common';
import {
  QR_DEVICE_HOURLY_DEFAULT,
  QR_PHONE_HOURLY_DEFAULT,
  qrAbuseHash,
  qrPhoneHash,
  setQrCounterStoreForTests,
  type QrCounterStore,
  type QrDevice,
} from 'src/lib/qr-abuse';
import { CustomerOrderService } from './customer-order.service';
import { DEFAULT_ORDERING_SETTINGS } from './interfaces';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

type Row = Record<string, any>;

/** Equality plus the few operators the guard uses. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    const actual = row[k];
    if (v === null) return actual === null || actual === undefined;
    if (v instanceof Date) return +actual === +v;
    if (v && typeof v === 'object') {
      return Object.entries(v).every(([op, x]) => {
        switch (op) {
          case 'in':
            return (x as unknown[]).includes(actual);
          case 'notIn':
            return !(x as unknown[]).includes(actual);
          case 'gte':
            return actual != null && +actual >= +(x as Date);
          case 'gt':
            return actual != null && +actual > +(x as Date);
          default:
            throw new Error(`unsupported op ${op}`);
        }
      });
    }
    return actual === v;
  });
}

class FakeCounters implements QrCounterStore {
  counts = new Map<string, number>();
  down = false;
  async get(key: string) {
    return this.down ? null : (this.counts.get(key) ?? 0);
  }
  async incr(key: string) {
    if (this.down) return null;
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n;
  }
}

const MENU = {
  items: [{ id: 'm-1', name: 'Thali', price: 300, isAvailable: true }],
};

function world(
  opts: {
    ordering?: Row;
    table?: Row;
    orders?: Row[];
    blocks?: Row[];
    address?: Row;
  } = {},
) {
  const tables: Row[] = [
    {
      id: 't-1',
      businessId: 'r-1',
      tableNumber: '4',
      qrToken: null,
      status: 'occupied',
      qrPausedAt: null,
      updatedAt: new Date('2026-10-07T09:00:00Z'),
      currentSession: { startedAt: '2026-10-07T09:00:00.000Z', qrPin: '4821' },
      ...opts.table,
    },
  ];
  const orders: Row[] = [...(opts.orders ?? [])];
  const blocks: Row[] = [...(opts.blocks ?? [])];
  const created: Row[] = [];
  const pickTable = (where: Row) =>
    tables.find((t) =>
      where.businessId_tableNumber
        ? t.businessId === where.businessId_tableNumber.businessId &&
          t.tableNumber === where.businessId_tableNumber.tableNumber
        : matches(t, where),
    ) ?? null;
  const tx = {
    order: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `o-new-${created.length + 1}`, ...data };
        created.push(row);
        orders.push({ ...row, createdAt: new Date(), deletedAt: null });
        return row;
      }),
    },
    auditLog: { create: jest.fn() },
  };
  const prisma = withStaleCatalogReads({
    business: {
      findUnique: jest.fn(async () => ({
        id: 'r-1',
        status: 'active',
        name: 'Cafe',
        slug: 'cafe',
        currency: 'INR',
        enabledFeatures: ['qr-ordering'],
        address: opts.address ?? {},
        settings: {
          ordering: { selfOrderEnabled: true, ...opts.ordering },
        },
      })),
    },
    table: {
      findUnique: jest.fn(async ({ where }: any) => {
        const t = pickTable(where);
        return t ? structuredClone(t) : null;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const t = pickTable(where);
        return t ? structuredClone(t) : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = tables.filter((t) => matches(t, where));
        hit.forEach((t) =>
          Object.assign(t, data, { updatedAt: new Date(+t.updatedAt + 1) }),
        );
        return { count: hit.length };
      }),
    },
    order: {
      findFirst: jest.fn(
        async ({ where }: any) => orders.find((o) => matches(o, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        orders.filter((o) => matches(o, where)),
      ),
      count: jest.fn(
        async ({ where }: any) =>
          orders.filter((o) => matches(o, where)).length,
      ),
      findUnique: jest.fn(async () => null),
    },
    qrBlock: {
      findFirst: jest.fn(
        async ({ where }: any) => blocks.find((b) => matches(b, where)) ?? null,
      ),
    },
    catalogHead: { findFirst: jest.fn(async () => ({ categories: MENU })) },
    customer: {
      findFirst: jest.fn(async () => ({ id: 'c-1' })),
      findUnique: jest.fn(async () => ({ id: 'c-1' })),
      create: jest.fn(),
    },
    $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
  });
  const service = new CustomerOrderService(
    prisma as never,
    { emitOrderCreated: jest.fn() } as never,
    { getUpiSettings: jest.fn(async () => ({ enabled: false })) } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
      incrementOrderUsage: jest.fn(),
    } as never,
    { isOrderPaymentConfigured: () => false } as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
  );
  // A fresh in-memory phone cooldown per world.
  return { service, prisma, tables, orders, created, tx, blocks };
}

let phoneSeq = 0;
const body = (extra: Row = {}) => ({
  tableNumber: '4',
  customerName: 'Asha',
  // A different phone per call, so the in-memory 10-minute cooldown (3 per
  // phone) never interferes unless a test wants the same phone.
  customerPhone: `+9198765${String(10000 + phoneSeq++).slice(-5)}`,
  items: [{ menuItemId: 'm-1', name: 'Thali', quantity: 1, basePrice: 300 }],
  ...extra,
});
const DEVICE: QrDevice = { id: 'device-aaaaaaaaaaaaaaaa', minted: false };
const OTHER: QrDevice = { id: 'device-bbbbbbbbbbbbbbbb', minted: false };
const codeOf = (err: any) => err?.getResponse?.()?.code;
const statusOf = (err: any) => err?.getStatus?.();

let counters: FakeCounters;
beforeEach(() => {
  counters = new FakeCounters();
  setQrCounterStoreForTests(counters);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setQrCounterStoreForTests(null);
  jest.restoreAllMocks();
});

describe('BE-OO-25: the seated-table gate is off by default (2026-10-11)', () => {
  const free = { status: 'available', currentSession: null };

  it('the default is off, and a business that never saved it reads off', async () => {
    expect(DEFAULT_ORDERING_SETTINGS.qrRequireSeated).toBe(false);
    const { service, prisma } = world();
    prisma.business.findUnique.mockResolvedValueOnce({
      settings: {},
    } as never);
    const read = await service.getOrderingSettings('r-1');
    expect(read.qrRequireSeated).toBe(false);
  });

  it('a table nobody seated takes the order, pending approval, flagged tableNotSeated', async () => {
    const { service, created } = world({ table: free });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
    expect(created[0].status).toBe('pending_approval');
    expect(created[0].riskFlags).toContain('tableNotSeated');
  });

  it('a seated table is not flagged', async () => {
    const { service, created } = world();
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created[0].riskFlags).not.toContain('tableNotSeated');
  });

  it('an owner who turned it on keeps it: explicit true still refuses', async () => {
    const { service, created } = world({
      ordering: { qrRequireSeated: true },
      table: free,
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_NOT_SEATED');
    expect(created).toHaveLength(0);
  });

  it('the QR info route says a free table can order (seated: true), so the page does not block', async () => {
    const { service } = world({ table: free });
    const info = await service.getPublicBusinessInfo(
      'cafe',
      '4',
      undefined,
      DEVICE,
    );
    expect(info.table).toMatchObject({ status: 'ok', seated: true });
    // An invalid QR still reveals nothing.
    const stale = world({ table: { ...free, qrToken: 'tok' } });
    const bad = await stale.service.getPublicBusinessInfo(
      'cafe',
      '4',
      'wrong',
      DEVICE,
    );
    expect(bad.table).toMatchObject({ status: 'invalid', seated: false });
  });

  it('the caps still apply on an unseated table: TABLE_PENDING_LIMIT, QR_DEVICE_LIMIT, QR_PHONE_LIMIT', async () => {
    const pending = (id: string) => ({
      id,
      businessId: 'r-1',
      tableId: 't-1',
      orderSource: 'customer_qr',
      status: 'pending_approval',
      deletedAt: null,
    });
    const full = world({
      table: free,
      orders: [pending('p-1'), pending('p-2')],
    });
    const err = await full.service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PENDING_LIMIT');
    expect(full.created).toHaveLength(0);

    const capped = world({ table: free });
    counters.counts.set(
      `dev:r-1:${qrAbuseHash('device', DEVICE.id)}`,
      QR_DEVICE_HOURLY_DEFAULT,
    );
    const capErr = await capped.service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(capErr)).toBe('QR_DEVICE_LIMIT');

    const phone = '+919812345679';
    counters.counts.set(
      `ph:r-1:${qrPhoneHash(phone)}`,
      QR_PHONE_HOURLY_DEFAULT,
    );
    const phoneErr = await world({ table: free })
      .service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        OTHER,
      )
      .catch((e) => e);
    expect(codeOf(phoneErr)).toBe('QR_PHONE_LIMIT');
  });

  it('the spam blocklist and a paused table still refuse an unseated table', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const blocked = world({
      table: free,
      blocks: [
        {
          businessId: 'r-1',
          kind: 'device',
          valueHash: qrAbuseHash('device', DEVICE.id),
          expiresAt: future,
        },
      ],
    });
    const err = await blocked.service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('QR_ORDERING_BLOCKED');
    expect(blocked.created).toHaveLength(0);

    const paused = world({ table: { ...free, qrPausedAt: new Date() } });
    const pausedErr = await paused.service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(pausedErr)).toBe('TABLE_QR_PAUSED');
  });
});

describe('BE-OO-25: the seated-table gate, when the owner turns it on', () => {
  // Off by default since 2026-10-11; these run with it switched on.
  const gated = (o: Parameters<typeof world>[0] = {}) =>
    world({ ...o, ordering: { qrRequireSeated: true, ...o.ordering } });

  it('a table nobody seated refuses QR place with 409 TABLE_NOT_SEATED, writing nothing', async () => {
    const { service, created } = gated({
      table: { status: 'available', currentSession: null },
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
    expect(codeOf(err)).toBe('TABLE_NOT_SEATED');
    expect(created).toHaveLength(0);
  });

  it('an occupied table (seated through the tables flow) takes the order', async () => {
    const { service, created } = gated();
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
  });

  it('an order staff opened on a free-looking table counts as seated', async () => {
    const { service, created } = gated({
      table: { status: 'available', currentSession: null },
      orders: [
        {
          id: 'o-pos',
          businessId: 'r-1',
          tableId: 't-1',
          status: 'active',
          deletedAt: null,
        },
      ],
    });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
  });

  it('a QR order still waiting for approval does not seat the table', async () => {
    const { service } = gated({
      table: { status: 'available', currentSession: null },
      orders: [
        {
          id: 'o-qr',
          businessId: 'r-1',
          tableId: 't-1',
          orderSource: 'customer_qr',
          status: 'pending_approval',
          deletedAt: null,
        },
      ],
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_NOT_SEATED');
  });

  it('a closed bill (completed order, table freed) is not seated', async () => {
    const { service } = gated({
      table: { status: 'available', currentSession: null },
      orders: [
        {
          id: 'o-done',
          businessId: 'r-1',
          tableId: 't-1',
          status: 'completed',
          deletedAt: null,
        },
      ],
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_NOT_SEATED');
  });

  it('with qrRequireSeated off, a free table takes the order', async () => {
    const { service, created } = world({
      ordering: { qrRequireSeated: false },
      table: { status: 'available', currentSession: null },
    });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
  });

  it('the QR info route reports seated / pinRequired / paused for a valid QR only', async () => {
    const seated = gated({ ordering: { qrTablePin: true } });
    const info = await seated.service.getPublicBusinessInfo(
      'cafe',
      '4',
      undefined,
      DEVICE,
    );
    expect(info.table).toEqual({
      tableNumber: '4',
      status: 'ok',
      seated: true,
      pinRequired: true,
      paused: false,
    });
    // The PIN itself is never on the public route.
    expect(JSON.stringify(info)).not.toContain('4821');

    const free = gated({
      table: { status: 'available', currentSession: null },
    });
    const freeInfo = await free.service.getPublicBusinessInfo(
      'cafe',
      '4',
      undefined,
      DEVICE,
    );
    expect(freeInfo.table).toMatchObject({
      status: 'ok',
      seated: false,
      pinRequired: false,
    });

    const paused = gated({ table: { qrPausedAt: new Date(), qrToken: 'tok' } });
    const stale = await paused.service.getPublicBusinessInfo(
      'cafe',
      '4',
      'wrong',
      DEVICE,
    );
    expect(stale.table).toEqual({
      tableNumber: '4',
      status: 'invalid',
      seated: false,
      pinRequired: false,
      paused: false,
    });
    const ok = await paused.service.getPublicBusinessInfo(
      'cafe',
      '4',
      'tok',
      DEVICE,
    );
    expect(ok.table?.paused).toBe(true);
  });

  it('the quote stays browsable on a table nobody seated', async () => {
    const { service } = gated({
      table: { status: 'available', currentSession: null },
    });
    const quote = await service.quoteCustomerOrder('cafe', {
      items: body().items,
    } as never);
    expect(quote.pricing.total).toBe(300);
  });
});

describe('BE-OO-26: the optional table PIN', () => {
  const pinWorld = (extra: Row = {}) =>
    world({ ordering: { qrTablePin: true }, ...extra });

  it('missing PIN: 400 TABLE_PIN_REQUIRED', async () => {
    const { service, created } = pinWorld();
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(400);
    expect(codeOf(err)).toBe('TABLE_PIN_REQUIRED');
    expect(created).toHaveLength(0);
  });

  it('wrong PIN: 400 TABLE_PIN_INVALID with the attempts left, and the PIN never appears in the error', async () => {
    const { service } = pinWorld();
    const err = await service
      .placeCustomerOrder('cafe', body({ tablePin: '0000' }) as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PIN_INVALID');
    expect(err.getResponse().details).toEqual({ attemptsLeft: 4 });
    expect(JSON.stringify(err.getResponse())).not.toContain('4821');
  });

  it('after 5 wrong PINs from one device it is locked for that table: 429 TABLE_PIN_LOCKED, even with the right PIN', async () => {
    const { service } = pinWorld();
    const left: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      const e = await service
        .placeCustomerOrder('cafe', body({ tablePin: '1111' }) as never, DEVICE)
        .catch((x) => x);
      expect(codeOf(e)).toBe('TABLE_PIN_INVALID');
      left.push(e.getResponse().details.attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1, 0]);
    const err = await service
      .placeCustomerOrder('cafe', body({ tablePin: '4821' }) as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(429);
    expect(codeOf(err)).toBe('TABLE_PIN_LOCKED');
    // Another device at the table is not locked.
    await service.placeCustomerOrder(
      'cafe',
      body({ tablePin: '4821' }) as never,
      OTHER,
    );
  });

  it('the right PIN places, once per device per session: the next order from that device needs none', async () => {
    const { service, created, tables } = pinWorld();
    await service.placeCustomerOrder(
      'cafe',
      body({ tablePin: '4821' }) as never,
      DEVICE,
    );
    // Remembered by hash on the session, never the raw id.
    expect(tables[0].currentSession.qrPinDevices).toEqual([
      qrAbuseHash('device', DEVICE.id),
    ]);
    expect(JSON.stringify(tables[0])).not.toContain(DEVICE.id);
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(2);
    // A different device still has to enter it.
    const err = await service
      .placeCustomerOrder('cafe', body() as never, OTHER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PIN_REQUIRED');
  });

  it('a new session (new PIN, no remembered devices) asks again', async () => {
    const { service, tables } = pinWorld();
    await service.placeCustomerOrder(
      'cafe',
      body({ tablePin: '4821' }) as never,
      DEVICE,
    );
    tables[0].currentSession = {
      startedAt: '2026-10-07T13:00:00.000Z',
      qrPin: '7777',
    };
    const err = await service
      .placeCustomerOrder('cafe', body({ tablePin: '4821' }) as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PIN_INVALID');
  });

  it('a session without a PIN gets one generated (and staff can read it)', async () => {
    const { service, tables } = pinWorld({
      table: { currentSession: { startedAt: '2026-10-07T09:00:00.000Z' } },
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PIN_REQUIRED');
    expect(tables[0].currentSession.qrPin).toMatch(/^\d{4}$/);
  });

  it('the placed order and its response never carry the PIN', async () => {
    const { service, created } = pinWorld();
    const res = await service.placeCustomerOrder(
      'cafe',
      body({ tablePin: '4821' }) as never,
      DEVICE,
    );
    expect(JSON.stringify(res)).not.toContain('4821');
    expect(JSON.stringify(created[0])).not.toContain('4821');
  });

  it('Redis down: wrong PINs still say invalid (attemptsLeft unknown), no lock', async () => {
    counters.down = true;
    const { service } = pinWorld();
    for (let i = 0; i < 6; i++) {
      const err = await service
        .placeCustomerOrder('cafe', body({ tablePin: '1111' }) as never, DEVICE)
        .catch((e) => e);
      expect(codeOf(err)).toBe('TABLE_PIN_INVALID');
    }
  });
});

describe('BE-OO-27: limits', () => {
  const pending = (id: string) => ({
    id,
    businessId: 'r-1',
    tableId: 't-1',
    orderSource: 'customer_qr',
    status: 'pending_approval',
    deletedAt: null,
  });

  it('a third pending QR order on one table: 409 TABLE_PENDING_LIMIT', async () => {
    const { service, created } = world({
      orders: [pending('p-1'), pending('p-2')],
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
    expect(codeOf(err)).toBe('TABLE_PENDING_LIMIT');
    expect(created).toHaveLength(0);
  });

  it('one pending order leaves room for one more', async () => {
    const { service, created } = world({ orders: [pending('p-1')] });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
  });

  it(`the per-device hourly cap: order ${QR_DEVICE_HOURLY_DEFAULT + 1} from one device is 429 QR_DEVICE_LIMIT`, async () => {
    const { service } = world();
    const key = `dev:r-1:${qrAbuseHash('device', DEVICE.id)}`;
    counters.counts.set(key, QR_DEVICE_HOURLY_DEFAULT - 1);
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(counters.counts.get(key)).toBe(QR_DEVICE_HOURLY_DEFAULT);
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(429);
    expect(codeOf(err)).toBe('QR_DEVICE_LIMIT');
    // Another device is fine.
    await service.placeCustomerOrder('cafe', body() as never, OTHER);
  });

  it('the per-phone hourly cap: 429 QR_PHONE_LIMIT, across devices', async () => {
    const { service } = world();
    const phone = '+919812345678';
    counters.counts.set(
      `ph:r-1:${qrPhoneHash(phone)}`,
      QR_PHONE_HOURLY_DEFAULT,
    );
    const err = await service
      .placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        OTHER,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('QR_PHONE_LIMIT');
  });

  it('counters only move on a placed order, keyed by hash (no raw device id or phone)', async () => {
    const { service } = world({
      ordering: { qrRequireSeated: true },
      table: { status: 'available', currentSession: null },
    });
    await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch(() => null);
    expect(counters.counts.size).toBe(0);
    const ok = world();
    const phone = '+919812345600';
    await ok.service.placeCustomerOrder(
      'cafe',
      body({ customerPhone: phone }) as never,
      DEVICE,
    );
    const keys = [...counters.counts.keys()].join(' ');
    expect(keys).not.toContain(DEVICE.id);
    expect(keys).not.toContain('9812345600');
    expect(counters.counts.size).toBe(2);
  });

  it('Redis unavailable: the caps allow (fail open), the pending limit still applies', async () => {
    counters.down = true;
    // Even a device already far over its cap would pass with Redis down.
    const { service, created } = world();
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(2);
    expect(counters.counts.size).toBe(0);
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(codeOf(err)).toBe('TABLE_PENDING_LIMIT');
  });
});

describe('BE-OO-29: blocked devices and phones, paused tables', () => {
  const future = new Date(Date.now() + 86_400_000);
  it('a device rejected as spam: 403 QR_ORDERING_BLOCKED with a generic message', async () => {
    const { service, created } = world({
      blocks: [
        {
          businessId: 'r-1',
          kind: 'device',
          valueHash: qrAbuseHash('device', DEVICE.id),
          expiresAt: future,
        },
      ],
    });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(403);
    expect(codeOf(err)).toBe('QR_ORDERING_BLOCKED');
    expect(err.getResponse().message).toBe(
      'Ordering is unavailable, please ask staff.',
    );
    expect(created).toHaveLength(0);
  });

  it('a phone rejected as spam is blocked from any device; an expired block is not', async () => {
    const phone = '+919811111111';
    const blocked = world({
      blocks: [
        {
          businessId: 'r-1',
          kind: 'phone',
          valueHash: qrPhoneHash(phone),
          expiresAt: future,
        },
      ],
    });
    const err = await blocked.service
      .placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        OTHER,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('QR_ORDERING_BLOCKED');

    const expired = world({
      blocks: [
        {
          businessId: 'r-1',
          kind: 'phone',
          valueHash: qrPhoneHash(phone),
          expiresAt: new Date(Date.now() - 1000),
        },
      ],
    });
    await expired.service.placeCustomerOrder(
      'cafe',
      body({ customerPhone: phone }) as never,
      OTHER,
    );
    expect(expired.created).toHaveLength(1);
  });

  it('a block at another business does not apply here', async () => {
    const { service, created } = world({
      blocks: [
        {
          businessId: 'r-2',
          kind: 'device',
          valueHash: qrAbuseHash('device', DEVICE.id),
          expiresAt: future,
        },
      ],
    });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created).toHaveLength(1);
  });

  it('a paused table: 409 TABLE_QR_PAUSED, generic message', async () => {
    const { service } = world({ table: { qrPausedAt: new Date() } });
    const err = await service
      .placeCustomerOrder('cafe', body() as never, DEVICE)
      .catch((e) => e);
    expect(statusOf(err)).toBe(409);
    expect(codeOf(err)).toBe('TABLE_QR_PAUSED');
    expect(err.getResponse().message).toBe(
      'Ordering is unavailable, please ask staff.',
    );
  });
});

describe('BE-OO-28: risk flags (hints, never block)', () => {
  it('first order from a minted device on a fresh session: firstOrderOnTable + newDevice; device stored as a hash', async () => {
    const { service, created } = world();
    await service.placeCustomerOrder('cafe', body() as never, {
      id: 'minted-cccccccccccccccc',
      minted: true,
    });
    expect(created[0].riskFlags).toEqual(['firstOrderOnTable', 'newDevice']);
    expect(created[0].qrDeviceHash).toBe(
      qrAbuseHash('device', 'minted-cccccccccccccccc'),
    );
    expect(JSON.stringify(created[0])).not.toContain('minted-cccccccccccccccc');
  });

  it('a known device with an earlier order this session: no flags', async () => {
    const hash = qrAbuseHash('device', DEVICE.id);
    const { service, created } = world({
      orders: [
        {
          id: 'o-earlier',
          businessId: 'r-1',
          tableId: 't-1',
          qrDeviceHash: hash,
          status: 'active',
          createdAt: new Date('2026-10-07T09:30:00Z'),
          updatedAt: new Date('2026-10-07T09:30:00Z'),
          timestamps: {},
          deletedAt: null,
        },
      ],
    });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created[0].riskFlags).toEqual([]);
  });

  it('farFromStore only when the diner sent a location and the business has a pin, over 1 km', async () => {
    const address = { coordinates: { lat: 12.9716, lng: 77.5946 } };
    const far = world({ address });
    await far.service.placeCustomerOrder(
      'cafe',
      body({ location: { lat: 12.99, lng: 77.5946 } }) as never,
      DEVICE,
    );
    expect(far.created[0].riskFlags).toContain('farFromStore');

    const near = world({ address });
    await near.service.placeCustomerOrder(
      'cafe',
      body({ location: { lat: 12.972, lng: 77.595 } }) as never,
      DEVICE,
    );
    expect(near.created[0].riskFlags).not.toContain('farFromStore');

    const noPin = world();
    await noPin.service.placeCustomerOrder(
      'cafe',
      body({ location: { lat: 40, lng: -70 } }) as never,
      DEVICE,
    );
    expect(noPin.created[0].riskFlags).not.toContain('farFromStore');

    const noLocation = world({ address });
    await noLocation.service.placeCustomerOrder(
      'cafe',
      body() as never,
      DEVICE,
    );
    expect(noLocation.created[0].riskFlags).not.toContain('farFromStore');
  });

  it('repeatRejectedDevice: this device had an order rejected here in the last 7 days', async () => {
    const hash = qrAbuseHash('device', DEVICE.id);
    const recent = new Date(Date.now() - 2 * 86_400_000);
    const { service, created } = world({
      orders: [
        {
          id: 'o-rejected',
          businessId: 'r-1',
          tableId: 't-9',
          qrDeviceHash: hash,
          status: 'cancelled',
          createdAt: recent,
          updatedAt: recent,
          timestamps: { rejectedAt: recent.toISOString() },
          deletedAt: null,
        },
      ],
    });
    await service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(created[0].riskFlags).toContain('repeatRejectedDevice');
    // A customer's own cancel is not a rejection.
    const cancelled = world({
      orders: [
        {
          id: 'o-own',
          businessId: 'r-1',
          tableId: 't-9',
          qrDeviceHash: hash,
          status: 'cancelled',
          createdAt: recent,
          updatedAt: recent,
          timestamps: { cancelledBy: 'customer' },
          deletedAt: null,
        },
      ],
    });
    await cancelled.service.placeCustomerOrder('cafe', body() as never, DEVICE);
    expect(cancelled.created[0].riskFlags).not.toContain(
      'repeatRejectedDevice',
    );
  });
});

describe('BE-QR-01: no prepay on table QR (BE-OO-30 removed)', () => {
  it('a QR order is placed with prepayRequired false, and the place response no longer carries it', async () => {
    const { service, created } = world();
    const res = await service.placeCustomerOrder(
      'cafe',
      body() as never,
      DEVICE,
    );
    expect(created[0]).toMatchObject({
      prepayRequired: false,
      status: 'pending_approval',
    });
    expect(res.order).not.toHaveProperty('prepayRequired');
  });

  it('a stored legacy threshold (even 0) is inert: the order still just waits for staff', async () => {
    for (const legacy of [
      { qrPrepayAbove: 0 },
      { qrPrepayAbove: 250 },
      { requirePrepayment: true },
    ]) {
      const { service, created } = world({ ordering: legacy as never });
      await service.placeCustomerOrder('cafe', body() as never, DEVICE);
      expect(created[0].prepayRequired).toBe(false);
      expect(created[0].status).toBe('pending_approval');
    }
  });

  it('the QR tracker drops prepayRequired, expiresAt and self-report; pay online waits for Accept', async () => {
    const { service, prisma } = world();
    const row = {
      id: 'o-1',
      orderNumber: 'ORD-1',
      businessId: 'r-1',
      status: 'pending_approval',
      paymentStatus: 'pending',
      orderType: 'dine_in',
      orderSource: 'customer_qr',
      // A legacy row stamped before BE-QR-01.
      prepayRequired: true,
      balanceDue: 900,
      pricing: { total: 900 },
      timestamps: {},
      trackingToken: 'tok',
      deletedAt: null,
      customerInfo: { trackingToken: 'tok' },
      items: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    (prisma.order as any).findUnique = jest.fn(async () => row);
    (prisma as any).payment = { findFirst: jest.fn(async () => null) };
    const waiting = (await service.getOrderByToken('tok')).order;
    expect(waiting).not.toHaveProperty('prepayRequired');
    expect(waiting.expiresAt).toBeNull();
    expect(waiting.canSelfReport).toBe(false);
    expect(waiting.canPayOnline).toBe(false);
    expect(waiting.canCancel).toBe(true);
  });
});

describe('review follow-ups', () => {
  it('PIN guesses from rotating device ids hit the per-table lock after 15', async () => {
    const { service } = world({ ordering: { qrTablePin: true } });
    for (let i = 0; i < 15; i++) {
      const e = await service
        .placeCustomerOrder('cafe', body({ tablePin: '1111' }) as never, {
          id: `rotating-${String(i).padStart(12, '0')}`,
          minted: false,
        })
        .catch((x) => x);
      expect(codeOf(e)).toBe('TABLE_PIN_INVALID');
    }
    const fresh = await service
      .placeCustomerOrder('cafe', body({ tablePin: '4821' }) as never, {
        id: 'brand-new-device-0000',
        minted: false,
      })
      .catch((x) => x);
    expect(codeOf(fresh)).toBe('TABLE_PIN_LOCKED');
  });

  it('a retry with a re-read location or the PIN is still the same request (fingerprint is the cart)', async () => {
    const { service, prisma, created } = world();
    const first = body({
      idempotencyKey: 'key-abcdefgh',
      location: { lat: 12.97, lng: 77.59 },
    });
    await service.placeCustomerOrder('cafe', first as never, DEVICE);
    const stored = created[0];
    (prisma.order as any).findUnique = jest.fn(async () => ({
      ...stored,
      orderSource: 'customer_qr',
    }));
    const retry = await service.placeCustomerOrder(
      'cafe',
      {
        ...first,
        location: { lat: 12.98, lng: 77.6 },
        tablePin: '4821',
      } as never,
      DEVICE,
    );
    expect((retry as any).idempotentReplay).toBe(true);
    expect(created).toHaveLength(1);
  });
});
