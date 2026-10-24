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
// QR place, later rounds and the phone burst (QA P2-10 / P2-11), with the
// real CustomerOrderService on a small in-memory prisma (the qr-anti-abuse
// harness) and a stub OrderService whose autoAcceptQrRound we control:
//  - a later round from a table whose party staff already accepted is
//    accepted at once (no awaiting-approval push), unless the owner turned it
//    off, the device was rejected lately, or the accept fails (then it waits);
//  - one phone places at most 3 QR orders in 10 minutes (429 QR_PHONE_LIMIT),
//    whatever its formatting; only placed orders count.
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
  ...jest.requireActual('src/lib/crypto/contact-seal'),
  buildEncryptedCustomerPii: () => ({ phone: 'enc' }),
  customerPhoneIndex: () => 'idx',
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

import { HttpException, Logger } from '@nestjs/common';
import { ACCEPTED_OPEN_ORDER_STATUSES } from '@ocopus/domain';
import {
  qrAbuseHash,
  setQrCounterStoreForTests,
  type QrCounterStore,
  type QrDevice,
} from 'src/lib/qr-abuse';
import { ORDER_AWAITING_APPROVAL_EVENT } from 'src/lib/events/push.events';
import { CustomerOrderService } from './customer-order.service';
import { DEFAULT_ORDERING_SETTINGS } from './interfaces';
import { tableHasAcceptedParty } from './qr-order-guard';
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

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
    if (k === 'AND') return (v as Row[]).every((w) => matches(row, w));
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
  async get(key: string) {
    return this.counts.get(key) ?? 0;
  }
  async incr(key: string) {
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n;
  }
}

const MENU = {
  items: [{ id: 'm-1', name: 'Thali', price: 300, isAvailable: true }],
};
const SESSION_START = '2026-10-07T09:00:00.000Z';

/** An order staff accepted for the party seated now. */
const acceptedQr = (overrides: Row = {}): Row => ({
  id: 'o-accepted',
  businessId: 'r-1',
  tableId: 't-1',
  orderSource: 'customer_qr',
  status: 'active',
  qrDeviceHash: qrAbuseHash('device', 'device-zzzzzzzzzzzzzzzz'),
  createdAt: new Date('2026-10-07T09:30:00.000Z'),
  updatedAt: new Date('2026-10-07T09:30:00.000Z'),
  timestamps: {},
  deletedAt: null,
  ...overrides,
});

function world(
  opts: {
    ordering?: Row;
    table?: Row;
    orders?: Row[];
    autoAccept?: jest.Mock;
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
      currentSession: { startedAt: SESSION_START, qrPin: '4821' },
      ...opts.table,
    },
  ];
  const orders: Row[] = [...(opts.orders ?? [])];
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
        address: {},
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
        hit.forEach((t) => Object.assign(t, data));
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
    qrBlock: { findFirst: jest.fn(async () => null) },
    catalogHead: { findFirst: jest.fn(async () => ({ categories: MENU })) },
    customer: {
      findFirst: jest.fn(async () => ({ id: 'c-1' })),
      findUnique: jest.fn(async () => ({ id: 'c-1' })),
      create: jest.fn(),
    },
    $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
  });
  // Accept the way OrderService does: the row turns active and is returned.
  const autoAcceptQrRound =
    opts.autoAccept ??
    jest.fn(async (_businessId: string, orderId: string) => {
      const row = orders.find((o) => o.id === orderId)!;
      row.status = 'active';
      return { message: 'Order active', order: { ...row } };
    });
  const events = { emit: jest.fn() };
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
    { autoAcceptQrRound } as never,
    undefined,
    events as never,
  );
  const awaitingPushes = () =>
    events.emit.mock.calls.filter(([e]) => e === ORDER_AWAITING_APPROVAL_EVENT);
  /** Close every QR order placed so far (the table's pending cap stays out of the way). */
  const closePlaced = () =>
    orders
      .filter((o) => o.id.startsWith('o-new-'))
      .forEach((o) => (o.status = 'completed'));
  return {
    service,
    prisma,
    orders,
    created,
    autoAcceptQrRound,
    events,
    awaitingPushes,
    closePlaced,
  };
}

let phoneSeq = 0;
const body = (extra: Row = {}) => ({
  tableNumber: '4',
  customerName: 'Asha',
  customerPhone: `+9198700${String(10000 + phoneSeq++).slice(-5)}`,
  items: [{ menuItemId: 'm-1', name: 'Thali', quantity: 1, basePrice: 300 }],
  ...extra,
});
let deviceSeq = 0;
const device = (): QrDevice => ({
  id: `device-${String(deviceSeq++).padStart(16, 'a')}`,
  minted: false,
});
const codeOf = (err: any) => err?.getResponse?.()?.code;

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

describe('tableHasAcceptedParty (QA P2-10)', () => {
  const spyDb = (result: Row | null = null) => ({
    order: { findFirst: jest.fn().mockResolvedValue(result) },
  });

  it('asks for an open accepted table-QR order on this table at this business, not deleted, in the session', async () => {
    const db = spyDb({ id: 'o-1' });
    const yes = await tableHasAcceptedParty(db as never, 'r-1', {
      id: 't-1',
      currentSession: { startedAt: SESSION_START, orderId: 'o-pos' },
    } as never);
    expect(yes).toBe(true);
    const { where } = db.order.findFirst.mock.calls[0][0];
    expect(where).toEqual({
      businessId: 'r-1',
      tableId: 't-1',
      orderSource: 'customer_qr',
      status: { in: [...ACCEPTED_OPEN_ORDER_STATUSES] },
      deletedAt: null,
      OR: [{ createdAt: { gte: new Date(SESSION_START) } }, { id: 'o-pos' }],
    });
    // A waiting order is not an accepted party.
    expect(where.status.in).not.toContain('pending_approval');
    expect(where.status.in).toEqual(
      expect.arrayContaining(['active', 'preparing', 'ready', 'serving']),
    );
  });

  it('a session without an order id scopes on its start only', async () => {
    const db = spyDb();
    await tableHasAcceptedParty(db as never, 'r-1', {
      id: 't-1',
      currentSession: { startedAt: SESSION_START },
    } as never);
    expect(db.order.findFirst.mock.calls[0][0].where.OR).toEqual([
      { createdAt: { gte: new Date(SESSION_START) } },
    ]);
  });

  it('no session start: never counts, and no query is made (every order waits for staff)', async () => {
    for (const currentSession of [null, {}, { startedAt: 'not a date' }]) {
      const db = spyDb();
      const yes = await tableHasAcceptedParty(db as never, 'r-1', {
        id: 't-1',
        currentSession,
      } as never);
      expect(yes).toBe(false);
      expect(db.order.findFirst).not.toHaveBeenCalled();
    }
  });

  it('against rows: an earlier party’s open bill, another table, a waiting order, a closed one, another business, a deleted one → false', async () => {
    const table = { id: 't-1', currentSession: { startedAt: SESSION_START } };
    const before = new Date('2026-10-07T08:00:00.000Z');
    const rowsThatDontCount = [
      acceptedQr({ createdAt: before }),
      acceptedQr({ tableId: 't-2' }),
      acceptedQr({ status: 'pending_approval' }),
      acceptedQr({ status: 'completed' }),
      acceptedQr({ status: 'cancelled' }),
      acceptedQr({ orderSource: 'pos' }),
      acceptedQr({ businessId: 'r-2' }),
      acceptedQr({ deletedAt: new Date() }),
    ];
    for (const row of rowsThatDontCount) {
      const db = {
        order: {
          findFirst: jest.fn(async ({ where }: any) =>
            matches(row, where) ? row : null,
          ),
        },
      };
      expect(
        await tableHasAcceptedParty(db as never, 'r-1', table as never),
      ).toBe(false);
    }
    // …while this party's accepted order, or the one the session names, counts.
    for (const row of [
      acceptedQr(),
      acceptedQr({ status: 'serving' }),
      acceptedQr({ id: 'o-named', createdAt: before }),
    ]) {
      const db = {
        order: {
          findFirst: jest.fn(async ({ where }: any) =>
            matches(row, where) ? row : null,
          ),
        },
      };
      expect(
        await tableHasAcceptedParty(db as never, 'r-1', {
          id: 't-1',
          currentSession: { startedAt: SESSION_START, orderId: 'o-named' },
        } as never),
      ).toBe(true);
    }
  });
});

describe('QA P2-10: a later round from an accepted table skips the queue', () => {
  it('the setting defaults on', () => {
    expect(DEFAULT_ORDERING_SETTINGS.qrSkipApprovalAfterAccept).toBe(true);
  });

  it('with an accepted party (setting never saved): auto-accepted, returned active, no awaiting-approval push', async () => {
    const { service, created, autoAcceptQrRound, awaitingPushes } = world({
      orders: [acceptedQr()],
    });
    const res = await service.placeCustomerOrder(
      'cafe',
      body() as never,
      device(),
    );
    // Placed as a waiting order, then accepted through OrderService.
    expect(created).toHaveLength(1);
    expect(created[0].status).toBe('pending_approval');
    expect(autoAcceptQrRound).toHaveBeenCalledTimes(1);
    expect(autoAcceptQrRound).toHaveBeenCalledWith('r-1', created[0].id);
    expect(res.order.id).toBe(created[0].id);
    expect(res.order.status).toBe('active');
    expect(awaitingPushes()).toHaveLength(0);
  });

  it('setting off: waits for staff, push emitted, no auto-accept', async () => {
    const { service, autoAcceptQrRound, awaitingPushes, created } = world({
      ordering: { qrSkipApprovalAfterAccept: false },
      orders: [acceptedQr()],
    });
    const res = await service.placeCustomerOrder(
      'cafe',
      body() as never,
      device(),
    );
    expect(autoAcceptQrRound).not.toHaveBeenCalled();
    expect(res.order.status).toBe('pending_approval');
    expect(awaitingPushes()).toEqual([
      [
        ORDER_AWAITING_APPROVAL_EVENT,
        expect.objectContaining({ orderId: created[0].id }),
      ],
    ]);
  });

  it.each([
    ['nothing else on the table', []],
    ['only a waiting QR order', [acceptedQr({ status: 'pending_approval' })]],
    ['a POS order (not a QR party)', [acceptedQr({ orderSource: 'pos' })]],
    [
      'an accepted QR order from an earlier party',
      [acceptedQr({ createdAt: new Date('2026-10-07T08:00:00.000Z') })],
    ],
    ['a closed QR order', [acceptedQr({ status: 'completed' })]],
    ['an accepted QR order at another table', [acceptedQr({ tableId: 't-2' })]],
  ])(
    'no accepted party (%s): waits for staff, push emitted',
    async (_label, orders) => {
      const { service, autoAcceptQrRound, awaitingPushes } = world({
        orders,
      });
      const res = await service.placeCustomerOrder(
        'cafe',
        body() as never,
        device(),
      );
      expect(autoAcceptQrRound).not.toHaveBeenCalled();
      expect(res.order.status).toBe('pending_approval');
      expect(awaitingPushes()).toHaveLength(1);
    },
  );

  it('a device staff rejected lately (repeatRejectedDevice) still waits, even at an accepted table', async () => {
    const d = device();
    const recent = new Date(Date.now() - 2 * 86_400_000);
    const { service, autoAcceptQrRound, awaitingPushes, created } = world({
      orders: [
        acceptedQr(),
        {
          id: 'o-rejected',
          businessId: 'r-1',
          tableId: 't-9',
          qrDeviceHash: qrAbuseHash('device', d.id),
          status: 'cancelled',
          createdAt: recent,
          updatedAt: recent,
          timestamps: { rejectedAt: recent.toISOString() },
          deletedAt: null,
        },
      ],
    });
    const res = await service.placeCustomerOrder('cafe', body() as never, d);
    expect(created[0].riskFlags).toContain('repeatRejectedDevice');
    expect(autoAcceptQrRound).not.toHaveBeenCalled();
    expect(res.order.status).toBe('pending_approval');
    expect(awaitingPushes()).toHaveLength(1);
  });

  it('auto-accept throwing (staff decided meanwhile): the order is still placed, waits, and the push goes out', async () => {
    const autoAccept = jest.fn().mockRejectedValue(
      Object.assign(new Error('This order was already decided.'), {
        status: 409,
      }),
    );
    const { service, awaitingPushes, created } = world({
      orders: [acceptedQr()],
      autoAccept,
    });
    const res = await service.placeCustomerOrder(
      'cafe',
      body() as never,
      device(),
    );
    expect(autoAccept).toHaveBeenCalledTimes(1);
    expect(res.order.id).toBe(created[0].id);
    expect(res.order.status).toBe('pending_approval');
    expect(awaitingPushes()).toHaveLength(1);
  });

  it('auto-accept answering without an order: treated as not accepted, push goes out', async () => {
    const { service, awaitingPushes } = world({
      orders: [acceptedQr()],
      autoAccept: jest.fn().mockResolvedValue({ order: null }),
    });
    const res = await service.placeCustomerOrder(
      'cafe',
      body() as never,
      device(),
    );
    expect(res.order.status).toBe('pending_approval');
    expect(awaitingPushes()).toHaveLength(1);
  });

  it('the caps still apply at an accepted table: a refused place never reaches auto-accept', async () => {
    const { service, autoAcceptQrRound, created, closePlaced } = world({
      orders: [acceptedQr()],
    });
    const phone = '+919811111111';
    for (let i = 0; i < 3; i++) {
      await service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        device(),
      );
      closePlaced();
    }
    expect(autoAcceptQrRound).toHaveBeenCalledTimes(3);
    const err = await service
      .placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        device(),
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('QR_PHONE_LIMIT');
    expect(created).toHaveLength(3);
    expect(autoAcceptQrRound).toHaveBeenCalledTimes(3);
  });
});

describe('QA P2-11: the per-phone burst on QR place', () => {
  it('the 4th order from one phone in 10 minutes, in any formatting: 429 QR_PHONE_LIMIT with retryAfter, nothing written', async () => {
    const { service, created, closePlaced } = world();
    for (const phone of ['+91 98765 43210', '09876543210', '9876543210']) {
      await service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        device(),
      );
      closePlaced();
    }
    expect(created).toHaveLength(3);
    const err = await service
      .placeCustomerOrder(
        'cafe',
        body({ customerPhone: '+919876543210' }) as never,
        device(),
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(codeOf(err)).toBe('QR_PHONE_LIMIT');
    expect(err.getResponse().retryAfter).toBeGreaterThan(0);
    expect(err.getResponse().retryAfter).toBeLessThanOrEqual(600);
    expect(created).toHaveLength(3);
  });

  it('another phone is unaffected', async () => {
    const { service, created, closePlaced } = world();
    for (let i = 0; i < 3; i++) {
      await service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: '9876543210' }) as never,
        device(),
      );
      closePlaced();
    }
    await service.placeCustomerOrder(
      'cafe',
      body({ customerPhone: '9876500000' }) as never,
      device(),
    );
    expect(created).toHaveLength(4);
  });

  it('refused attempts do not use the budget: 3 failed places, then 3 placed', async () => {
    const { service, created, closePlaced } = world();
    const phone = '9876543210';
    for (let i = 0; i < 3; i++) {
      const err = await service
        .placeCustomerOrder(
          'cafe',
          body({ customerPhone: phone, tableNumber: '99' }) as never,
          device(),
        )
        .catch((e) => e);
      expect(err.getStatus()).toBe(404);
    }
    for (let i = 0; i < 3; i++) {
      await service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: phone }) as never,
        device(),
      );
      closePlaced();
    }
    expect(created).toHaveLength(3);
  });

  it('the window frees up after 10 minutes', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    const t0 = Date.parse('2026-10-07T10:00:00.000Z');
    nowSpy.mockReturnValue(t0);
    const { service, created, closePlaced } = world();
    for (let i = 0; i < 3; i++) {
      await service.placeCustomerOrder(
        'cafe',
        body({ customerPhone: '9876543210' }) as never,
        device(),
      );
      closePlaced();
    }
    nowSpy.mockReturnValue(t0 + 10 * 60 * 1000 + 1);
    await service.placeCustomerOrder(
      'cafe',
      body({ customerPhone: '9876543210' }) as never,
      device(),
    );
    expect(created).toHaveLength(4);
  });

  it('concurrent places from one phone: at most 3 are placed', async () => {
    // The cap is "3 per phone per 10 minutes". Five requests in flight at once
    // (a double-tapping or scripted guest) must not all get through.
    const { service, created } = world();
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        service.placeCustomerOrder(
          'cafe',
          body({ customerPhone: '9876543210' }) as never,
          device(),
        ),
      ),
    );
    const refused = results.filter(
      (r) =>
        r.status === 'rejected' &&
        codeOf((r as PromiseRejectedResult).reason) === 'QR_PHONE_LIMIT',
    );
    expect(created.length).toBeLessThanOrEqual(3);
    expect(refused.length).toBeGreaterThanOrEqual(2);
  });
});
