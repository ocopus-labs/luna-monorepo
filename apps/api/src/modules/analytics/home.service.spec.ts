/**
 * The business home (analytics-brief §6.1, §7.2, BE-ANA-02, BE-ANA-07).
 *
 * Every member reads `GET …/home`, so the contract this spec proves is:
 *
 *  1. **No money, for any role.** A walker visits every key of the whole
 *     response and fails on anything that looks like an amount, with an
 *     explicit list of the non-money keys that happen to match. The source
 *     services are seeded *with* money (drawer expected cash, hour values,
 *     item values, order totals, expense amounts) so a field copied through
 *     by accident is caught.
 *  2. **Feature off → line null, query never run.**
 *  3. **Role-gated lines** (approvals, on duty) are MANAGER+: for STAFF they
 *     are null and their services are never called.
 *  4. **One failing line** is null with an `errors[]` entry; the rest of the
 *     response is intact.
 *  5. **Low stock** counts what the inventory list returns.
 *
 * The reporting SQL itself is proven against Postgres in
 * `src/lib/reporting/sales.spec.ts`; here `$queryRaw` is routed by SQL text.
 * `AnalyticsService` is real (its `range()` resolves the business context
 * and the window); the other services are hand-built mocks.
 */
import { Logger } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { AnalyticsService } from './analytics.service';
import { HomeService } from './home.service';

const R = USER_ROLES;
/** `expect.objectContaining`, typed for nesting inside an object literal. */
const containing = (o: object): unknown => expect.objectContaining(o);
const TZ = 'Asia/Kolkata';
/** Saturday 10 Oct 2026, 14:05 IST. */
const NOW = new Date('2026-10-10T08:35:00.000Z');

const ALL_FEATURES = [
  'tables',
  'kds',
  'expenses',
  'inventory',
  'team',
  'reservations',
  'qr-ordering',
];

interface RawQuery {
  text: string;
  values: unknown[];
}

/**
 * The folded figures statement (perf PR 2), seeded with money the home must
 * drop: hour values, and nothing else that could leak.
 */
const FOLD_ROW = {
  counts: { orders: 12, open: 3, completed: 8, cancelled: 1 },
  live: { open: 3, tickets: 2, oldest: Date.parse('2026-10-10T08:10:00.000Z') },
  hours: [
    { hour: 13, orders: 4, value: '1234.00' },
    { hour: 14, orders: 1, value: '250.00' },
  ],
  previous_hours: [
    { hour: 13, orders: 4, value: '1234.00' },
    { hour: 14, orders: 1, value: '250.00' },
  ],
  today_trading: { first: 9, last: 22 },
  recent: [
    {
      id: 'o-1',
      order_number: 'ORD-1',
      daily_number: null,
      order_type: 'dine_in',
      order_source: 'pos',
      status: 'completed',
      payment_status: 'paid',
      table_number: 'T4',
      created: Date.parse('2026-10-10T07:00:00.000Z'),
    },
  ],
  tables: { total: 10, occupied: 4, total_capacity: 40, occupied_capacity: 14 },
  drawer: {
    open: {
      opened_at: Date.parse('2026-10-10T03:30:00.000Z'),
      opened_by: 'Asha',
    },
    last_closed: null,
  },
  reservations: {
    next: { time: '19:30', party_size: 4, table_number: 'T2' },
    remaining: 3,
  },
};

function rawRouter(fold?: Record<string, unknown>) {
  return jest.fn((q: RawQuery) => {
    const text = q?.text ?? '';
    // The folded figures statement (perf PR 2). Off by default: the specs
    // below then prove the line-by-line fallback it falls back to.
    if (/AS today_trading/.test(text)) {
      return fold
        ? Promise.resolve([fold])
        : Promise.reject(new Error('fold not routed'));
    }
    // liveOrders (M27).
    if (/AS tickets/.test(text)) {
      return Promise.resolve([
        { open: 3, tickets: 2, oldest: new Date('2026-10-10T08:10:00.000Z') },
      ]);
    }
    // orderCounts (M10/M11).
    if (/AS completed/.test(text)) {
      return Promise.resolve([
        { orders: 12, open: 3, completed: 8, cancelled: 1 },
      ]);
    }
    // tradingHours.
    if (/AS first/.test(text)) {
      return Promise.resolve([{ first: 9, last: 22 }]);
    }
    // placedOrdersByHour (M19): seeded with money the home must drop.
    if (/AS hour/.test(text)) {
      return Promise.resolve([
        { hour: 13, orders: 4, value: '1234.00' },
        { hour: 14, orders: 1, value: '250.00' },
      ]);
    }
    // itemSales (M16): seeded with money the home must drop.
    if (/WITH lines AS/.test(text)) {
      return Promise.resolve([
        {
          key: 'mi-1',
          menu_item_id: 'mi-1',
          name: 'Paneer Tikka',
          category_id: 'cat-1',
          quantity: '5',
          value: '1500.00',
          total_quantity: '7',
          total_value: '1900.00',
        },
        {
          key: 'mi-2',
          menu_item_id: 'mi-2',
          name: 'Lassi',
          category_id: 'cat-2',
          quantity: '2',
          value: '400.00',
          total_quantity: '7',
          total_value: '1900.00',
        },
      ]);
    }
    return Promise.reject(new Error(`unrouted query: ${text.slice(0, 80)}`));
  });
}

const lowStockItem = (id: string, name: string, stockBase: string) => ({
  id,
  name,
  stockBase,
  parBase: '2000.000',
  displayUnit: 'kg',
  baseUnit: 'g',
  status: 'low_stock',
  // Cost fields the inventory list carries for cost roles; never copied.
  avgCostBase: '0.38',
  stockValue: '190.00',
});

function makeMocks(
  opts: {
    features?: string[];
    lowStock?: ReturnType<typeof lowStockItem>[];
    /** Answer the folded statement with this row (perf PR 2). */
    fold?: Record<string, unknown>;
    cache?: unknown;
  } = {},
) {
  const prisma = {
    // QA-F3 DSH-6: the transfers line (source-side counts by status).
    stockTransfer: {
      groupBy: jest.fn().mockResolvedValue([
        { status: 'requested', _count: { _all: 2 } },
        { status: 'approved', _count: { _all: 1 } },
      ]),
    },
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'r-1',
        timezone: TZ,
        currency: 'INR',
        enabledFeatures: opts.features ?? ALL_FEATURES,
      }),
    },
    order: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'o-1',
          orderNumber: 'ORD-1',
          orderType: 'dine_in',
          orderSource: 'pos',
          status: 'completed',
          paymentStatus: 'paid',
          tableNumber: 'T4',
          createdAt: new Date('2026-10-10T07:00:00.000Z'),
          pricing: { total: 590, subtotal: 500, taxAmount: 90 },
        },
      ]),
      findFirst: jest
        .fn()
        .mockResolvedValue({ createdAt: new Date('2026-01-02T05:00:00.000Z') }),
    },
    reservation: {
      findFirst: jest.fn().mockResolvedValue({
        reservationTime: '19:30',
        partySize: 4,
        table: { tableNumber: 'T2' },
      }),
      count: jest.fn().mockResolvedValue(3),
    },
    $queryRaw: rawRouter(opts.fold),
  };
  const tables = {
    getTableStats: jest.fn().mockResolvedValue({
      total: 10,
      available: 6,
      occupied: 4,
      reserved: 0,
      maintenance: 0,
      totalCapacity: 40,
      occupiedCapacity: 14,
    }),
  };
  const drawers = {
    getCurrentSession: jest.fn().mockResolvedValue({
      session: {
        id: 'cd-1',
        openedAt: new Date('2026-10-10T03:30:00.000Z'),
        openedBy: { id: 'u-9', name: 'Asha' },
        openingFloat: 2000,
        expectedCash: 5450.5,
        cashSales: 3450.5,
        totals: { cashIn: 0, cashOut: 0 },
      },
      lastClosed: null,
      currency: 'INR',
      varianceNoteThreshold: 100,
      asOf: NOW.toISOString(),
    }),
  };
  const expenses = {
    findPending: jest.fn().mockResolvedValue({
      total: 3,
      items: [],
      totalAmount: 999,
    }),
  };
  // QA-F3 DSH-2: the Stock page's buckets (stock 0 = Out, else Low), the
  // five lowest first, as `getReorderSummary` answers.
  const reorderOf = (list: ReturnType<typeof lowStockItem>[]) => {
    const out = list.filter((i) => Number(i.stockBase) === 0).length;
    const sorted = [...list].sort(
      (a, b) =>
        Number(a.stockBase) - Number(b.stockBase) ||
        a.name.localeCompare(b.name),
    );
    return { low: list.length - out, out, items: sorted.slice(0, 5) };
  };
  const inventory = {
    getReorderSummary: jest
      .fn()
      .mockResolvedValue(
        reorderOf(
          opts.lowStock ?? [
            lowStockItem('i-1', 'Paneer', '500.000'),
            lowStockItem('i-2', 'Onion', '1500.000'),
            lowStockItem('i-3', 'Rice', '0.000'),
            lowStockItem('i-4', 'Ghee', '250.000'),
            lowStockItem('i-5', 'Atta', '1999.000'),
            lowStockItem('i-6', 'Curd', '100.000'),
            lowStockItem('i-7', 'Salt', '1000.000'),
          ],
        ),
      ),
  };
  const clock = {
    getActive: jest.fn().mockResolvedValue({
      count: 2,
      rows: [{ id: 's-1' }, { id: 's-2' }],
    }),
  };
  const analytics = new AnalyticsService(
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const service = new HomeService(
    prisma as any,
    analytics,
    tables as any,
    drawers as any,
    expenses as any,
    inventory as any,
    clock as any,
    opts.cache as any,
  );
  return { service, prisma, tables, drawers, expenses, inventory, clock };
}

/** Every key path in a value, arrays as `[]`. */
function keyPaths(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((v) => keyPaths(v, `${path}[]`));
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([k, v]) => {
        const p = path ? `${path}.${k}` : k;
        return [p, ...keyPaths(v, p)];
      },
    );
  }
  return [];
}

const MONEY_KEY = /total|amount|revenue|sales|value|price|expected/i;

/**
 * Keys that match `MONEY_KEY` but are not money: the number of tables and
 * of seats, and the units sold over every item (a quantity, not a value).
 * Anything else matching is a leak.
 */
const ALLOWED_NON_MONEY = new Set([
  'live.tables.total',
  'live.tables.totalSeats',
  'topItemsTotalQuantity',
]);

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('HomeService.getHome — no money for any role (BE-ANA-02)', () => {
  it.each([R.STAFF, R.MANAGER, R.RESTAURANT_OWNER, R.ACCOUNTANT])(
    '%s: no money key anywhere in the response',
    async (role) => {
      const m = makeMocks();
      const home = await m.service.getHome('r-1', {}, role, NOW);

      const paths = [...new Set(keyPaths(home))];
      const leaks = paths.filter(
        (p) =>
          MONEY_KEY.test(p.split('.').pop() ?? '') && !ALLOWED_NON_MONEY.has(p),
      );
      expect(leaks).toEqual([]);
      // The allow-list is live (tables are on): it must not go stale.
      for (const p of ALLOWED_NON_MONEY) expect(paths).toContain(p);

      // No seeded amount survives anywhere, under any key.
      const json = JSON.stringify(home);
      for (const amount of [
        '1234',
        '1500',
        '1900',
        '590',
        '5450.5',
        '3450.5',
        '999',
        '190',
      ]) {
        expect(json).not.toMatch(
          new RegExp(`:${amount.replace('.', '\\.')}[,}]`),
        );
      }
    },
  );

  it('the open drawer is status words only, never an amount', async () => {
    const m = makeMocks();
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.drawer).toEqual({
      status: 'open',
      openedAt: '2026-10-10T03:30:00.000Z',
      openedBy: 'Asha',
      closedAt: null,
    });
    for (const v of Object.values(home.live.drawer)) {
      expect(typeof v).not.toBe('number');
    }
  });

  it('a closed drawer reports when, not how much', async () => {
    const m = makeMocks();
    m.drawers.getCurrentSession.mockResolvedValue({
      session: null,
      lastClosed: {
        id: 'cd-0',
        closedAt: new Date('2026-10-09T17:00:00.000Z'),
        countedCash: 4800,
        expectedCash: 5000,
        variance: -200,
      },
      currency: 'INR',
      varianceNoteThreshold: 100,
      asOf: NOW.toISOString(),
    });
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.drawer).toEqual({
      status: 'closed',
      openedAt: null,
      openedBy: null,
      closedAt: '2026-10-09T17:00:00.000Z',
    });
  });

  it('a business that never opened a drawer has no drawer line', async () => {
    const m = makeMocks();
    m.drawers.getCurrentSession.mockResolvedValue({
      session: null,
      lastClosed: null,
      currency: 'INR',
      varianceNoteThreshold: 100,
      asOf: NOW.toISOString(),
    });
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.drawer).toBeNull();
    expect(home.errors).toEqual([]);
  });

  it('top items and recent orders carry counts and identity, not values', async () => {
    const m = makeMocks();
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.topItems).toEqual([
      { key: 'mi-1', name: 'Paneer Tikka', image: null, quantity: 5 },
      { key: 'mi-2', name: 'Lassi', image: null, quantity: 2 },
    ]);
    // Units over every item, not only the listed ones; never total_value.
    expect(home.topItemsTotalQuantity).toBe(7);
    expect(Object.keys(home.recentOrders[0]).sort()).toEqual(
      [
        'createdAt',
        'dailyNumber',
        'id',
        'orderNumber',
        'orderSource',
        'orderType',
        'paymentStatus',
        'status',
        'tableNumber',
      ].sort(),
    );
    expect(home.hours.buckets).toHaveLength(24);
    expect(home.hours.buckets[13]).toEqual({
      hour: 13,
      orders: 4,
      previousOrders: 4,
    });
  });
});

describe('HomeService.getHome — features off', () => {
  it.each([R.STAFF, R.MANAGER])(
    '%s: every feature line is null and its query never runs',
    async (role) => {
      const m = makeMocks({ features: [] });
      const home = await m.service.getHome('r-1', {}, role, NOW);

      expect(home.live).toMatchObject({
        kitchen: null,
        tables: null,
        approvals: null,
        lowStock: null,
        reservations: null,
        onDuty: null,
      });
      expect(m.tables.getTableStats).not.toHaveBeenCalled();
      expect(m.expenses.findPending).not.toHaveBeenCalled();
      expect(m.inventory.getReorderSummary).not.toHaveBeenCalled();
      expect(m.clock.getActive).not.toHaveBeenCalled();
      expect(m.prisma.reservation.findFirst).not.toHaveBeenCalled();
      expect(m.prisma.reservation.count).not.toHaveBeenCalled();
      expect(home.features).toEqual({
        kds: false,
        tables: false,
        reservations: false,
        inventory: false,
        expenses: false,
        team: false,
        qrOrdering: false,
      });
      // Not a failure: no error entries for lines that are simply off.
      expect(home.errors).toEqual([]);
      // The always-on parts still answer.
      expect(home.orders).toEqual({
        orders: 12,
        open: 3,
        completed: 8,
        cancelled: 1,
      });
      expect(home.live.openOrders).toBe(3);
    },
  );

  it('everything on: every line is present for a manager', async () => {
    const m = makeMocks();
    const home = await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    expect(home.live.kitchen).toEqual({
      tickets: 2,
      oldestAt: '2026-10-10T08:10:00.000Z',
      oldestMinutes: 25,
      slaMinutes: 20,
    });
    expect(home.live.tables).toEqual({
      occupied: 4,
      total: 10,
      occupiedSeats: 14,
      totalSeats: 40,
    });
    expect(home.live.reservations).toEqual({
      next: { time: '19:30', partySize: 4, tableNumber: 'T2' },
      remainingToday: 3,
    });
    // Bookings from now on, on the business calendar and clock.
    expect(m.prisma.reservation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({
          businessId: 'r-1',
          reservationDate: '2026-10-10',
          reservationTime: { gte: '14:05' },
        }),
      }),
    );
  });

  it('reservations are a today-only line: another day never reads them', async () => {
    const m = makeMocks();
    const home = await m.service.getHome(
      'r-1',
      { from: '2026-10-09', to: '2026-10-09' },
      R.MANAGER,
      NOW,
    );
    expect(home.isToday).toBe(false);
    expect(home.live.reservations).toBeNull();
    expect(m.prisma.reservation.findFirst).not.toHaveBeenCalled();
    expect(home.hours.currentHour).toBeNull();
  });
});

describe('HomeService.getHome — role-gated lines', () => {
  it('STAFF with expenses and team on: no approvals or on-duty, never read', async () => {
    const m = makeMocks({ features: ['expenses', 'team'] });
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.approvals).toBeNull();
    expect(home.live.onDuty).toBeNull();
    expect(m.expenses.findPending).not.toHaveBeenCalled();
    expect(m.clock.getActive).not.toHaveBeenCalled();
  });

  it('ACCOUNTANT is not a manager for these lines', async () => {
    const m = makeMocks({ features: ['expenses', 'team'] });
    const home = await m.service.getHome('r-1', {}, R.ACCOUNTANT, NOW);
    expect(home.live.approvals).toBeNull();
    expect(home.live.onDuty).toBeNull();
    expect(m.expenses.findPending).not.toHaveBeenCalled();
    expect(m.clock.getActive).not.toHaveBeenCalled();
  });

  it('an unknown or missing role gets least privilege', async () => {
    const m = makeMocks({ features: ['expenses', 'team'] });
    const home = await m.service.getHome('r-1', {}, '', NOW);
    expect(home.live.approvals).toBeNull();
    expect(home.live.onDuty).toBeNull();
    expect(m.expenses.findPending).not.toHaveBeenCalled();
  });

  it.each([R.MANAGER, R.RESTAURANT_OWNER])(
    '%s: approvals and on-duty are counts',
    async (role) => {
      const m = makeMocks({ features: ['expenses', 'team'] });
      const home = await m.service.getHome('r-1', {}, role, NOW);
      expect(home.live.approvals).toEqual({ pending: 3 });
      expect(home.live.onDuty).toEqual({ count: 2 });
      expect(m.expenses.findPending).toHaveBeenCalledWith('r-1', { limit: 0 });
      expect(m.clock.getActive).toHaveBeenCalledWith('r-1');
    },
  );
});

describe('HomeService.getHome — one failing line', () => {
  it('tables rejects: tables null, one error entry, the rest intact', async () => {
    const m = makeMocks();
    m.tables.getTableStats.mockRejectedValue(new Error('db timeout'));
    const home = await m.service.getHome('r-1', {}, R.MANAGER, NOW);

    expect(home.live.tables).toBeNull();
    expect(home.errors).toEqual([{ line: 'tables', code: 'HOME_LINE_FAILED' }]);
    // The error never echoes the underlying message to the client.
    expect(JSON.stringify(home.errors)).not.toContain('db timeout');

    // Everything else still answers.
    expect(home.orders.orders).toBe(12);
    expect(home.live.openOrders).toBe(3);
    expect(home.live.kitchen?.tickets).toBe(2);
    expect(home.live.drawer?.status).toBe('open');
    expect(home.live.approvals).toEqual({ pending: 3 });
    expect(home.live.lowStock?.count).toBe(7);
    expect(home.live.reservations?.remainingToday).toBe(3);
    expect(home.live.onDuty).toEqual({ count: 2 });
    expect(home.topItems).toHaveLength(2);
    expect(home.features.tables).toBe(true);
  });

  it('two failing lines: both reported, independently', async () => {
    const m = makeMocks();
    m.inventory.getReorderSummary.mockRejectedValue(new Error('x'));
    m.drawers.getCurrentSession.mockRejectedValue(new Error('y'));
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.lowStock).toBeNull();
    expect(home.live.drawer).toBeNull();
    expect(home.errors).toEqual(
      expect.arrayContaining([
        { line: 'lowStock', code: 'HOME_LINE_FAILED' },
        { line: 'drawer', code: 'HOME_LINE_FAILED' },
      ]),
    );
    expect(home.errors).toHaveLength(2);
    expect(home.live.tables?.occupied).toBe(4);
  });
});

describe('HomeService.getHome — low stock', () => {
  it('count is Low + Out on the Stock page buckets; five items shown, lowest first', async () => {
    const m = makeMocks();
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.lowStock?.count).toBe(7);
    expect(home.live.lowStock?.low).toBe(6);
    expect(home.live.lowStock?.out).toBe(1);
    expect(m.inventory.getReorderSummary).toHaveBeenCalledWith('r-1', 5);
    expect(home.live.lowStock?.items.map((i) => i.id)).toEqual([
      'i-3',
      'i-6',
      'i-4',
      'i-1',
      'i-7',
    ]);
    // Display quantity in the display unit (g → kg).
    expect(home.live.lowStock?.items[3]).toEqual({
      id: 'i-1',
      name: 'Paneer',
      quantity: 0.5,
      unit: 'kg',
    });
  });

  it.each([0, 1, 3])('%i low items → count %i', async (n) => {
    const items = Array.from({ length: n }, (_, i) =>
      lowStockItem(`i-${i}`, `Item ${i}`, String(100 * (i + 1))),
    );
    const m = makeMocks({ lowStock: items });
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(home.live.lowStock?.count).toBe(n);
    expect(home.live.lowStock?.items).toHaveLength(n);
  });
});

describe('HomeService.getHome — transfers (QA-F3 DSH-6)', () => {
  it('MANAGER+ with stock-transfers: requests waiting on this outlet as the source', async () => {
    const m = makeMocks({ features: [...ALL_FEATURES, 'stock-transfers'] });
    const home = await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    expect(home.live.transfers).toEqual({ requested: 2, approved: 1 });
    expect(m.prisma.stockTransfer.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'r-1', status: { in: ['requested', 'approved'] } },
      }),
    );
  });

  it('STAFF, or the feature off: no line and no query', async () => {
    const staff = makeMocks({ features: [...ALL_FEATURES, 'stock-transfers'] });
    expect(
      (await staff.service.getHome('r-1', {}, R.STAFF, NOW)).live.transfers,
    ).toBeNull();
    const off = makeMocks();
    expect(
      (await off.service.getHome('r-1', {}, R.MANAGER, NOW)).live.transfers,
    ).toBeNull();
    expect(staff.prisma.stockTransfer.groupBy).not.toHaveBeenCalled();
    expect(off.prisma.stockTransfer.groupBy).not.toHaveBeenCalled();
  });
});

describe('HomeService.getHome — tenant scope and window', () => {
  it('every read is scoped to the business, on business-timezone days', async () => {
    const m = makeMocks();
    const home = await m.service.getHome('r-1', {}, R.MANAGER, NOW);

    const calls = m.prisma.$queryRaw.mock.calls.map((c) => c[0]);
    expect(calls.length).toBeGreaterThan(0);
    for (const q of calls) expect(q.values).toContain('r-1');
    expect(m.prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: containing({
          businessId: 'r-1',
          deletedAt: null,
          createdAt: {
            gte: new Date('2026-10-09T18:30:00.000Z'),
            lt: new Date('2026-10-10T18:30:00.000Z'),
          },
        }),
      }),
    );
    expect(m.tables.getTableStats).toHaveBeenCalledWith('r-1');
    expect(m.drawers.getCurrentSession).toHaveBeenCalledWith('r-1');

    expect(home.range).toEqual({
      from: '2026-10-10',
      to: '2026-10-10',
      timeZone: TZ,
    });
    expect(home.isToday).toBe(true);
    expect(home.hours.currentHour).toBe(14);
    expect(home.hours.comparison).toEqual({
      mode: 'same_weekday',
      from: '2026-10-03',
      to: '2026-10-03',
      cutoff: '14:05',
    });
    expect(home.firstOrderAt).toBe('2026-01-02T05:00:00.000Z');
  });
});

describe('HomeService.getHome - the folded statement (perf PR 2)', () => {
  it.each([R.STAFF, R.MANAGER])(
    '%s: the same home from one figures statement, still no money',
    async (role) => {
      const folded = makeMocks({ fold: FOLD_ROW });
      const legacy = makeMocks();
      const a = await folded.service.getHome('r-1', {}, role, NOW);
      const b = await legacy.service.getHome('r-1', {}, role, NOW);
      expect(a).toEqual(b);
      expect(a.errors).toEqual([]);
      // No per-line service read: tables, drawer and bookings came with it.
      expect(folded.tables.getTableStats).not.toHaveBeenCalled();
      expect(folded.drawers.getCurrentSession).not.toHaveBeenCalled();
      expect(folded.prisma.reservation.findFirst).not.toHaveBeenCalled();
      expect(folded.prisma.order.findMany).not.toHaveBeenCalled();
      const json = JSON.stringify(a);
      expect(json).not.toMatch(/:1234[,}]/);
      expect(json).not.toMatch(/"value"/);
    },
  );

  it('one statement carries the figures, scoped to the business in every part', async () => {
    const m = makeMocks({ fold: FOLD_ROW });
    await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    const fold = m.prisma.$queryRaw.mock.calls
      .map((c) => c[0])
      .filter((q) => /AS today_trading/.test(q.text));
    expect(fold).toHaveLength(1);
    const { text, values } = fold[0];
    for (const table of [
      'orders o',
      'tables t',
      'cash_drawer_sessions s',
      'reservations r',
    ]) {
      expect(text).toContain(`FROM ${table}`);
    }
    // Every business id bound is this one; each part filters on it.
    const ids = values.filter(
      (v: unknown) => typeof v === 'string' && /^r-/.test(v),
    );
    expect(new Set(ids)).toEqual(new Set(['r-1']));
    expect(ids.length).toBeGreaterThanOrEqual(8);
  });

  it('features off: no table or booking part in the statement', async () => {
    const m = makeMocks({
      features: [],
      fold: { ...FOLD_ROW, tables: null, reservations: null },
    });
    const home = await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    const text = m.prisma.$queryRaw.mock.calls
      .map((c) => c[0].text)
      .find((t) => /AS today_trading/.test(t))!;
    expect(text).not.toContain('FROM tables t');
    expect(text).not.toContain('FROM reservations r');
    expect(home.live.tables).toBeNull();
    expect(home.live.reservations).toBeNull();
  });

  it('trading hours: 28 days before today (cached per day) merged with today', async () => {
    const m = makeMocks({
      fold: { ...FOLD_ROW, today_trading: { first: 7, last: 15 } },
    });
    const home = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    // Past days (router: 9-22) merged with today (7-15).
    expect(home.hours.tradingHours).toEqual({ first: 7, last: 22 });
    const past = m.prisma.$queryRaw.mock.calls
      .map((c) => c[0])
      .filter((q) => /AS first/.test(q.text));
    expect(past).toHaveLength(1);
    // The window ends at today's start, 00:00 IST.
    expect(past[0].values).toContainEqual(new Date('2026-10-09T18:30:00.000Z'));
    await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    expect(
      m.prisma.$queryRaw.mock.calls.filter((c) => /AS first/.test(c[0].text)),
    ).toHaveLength(1);
  });
});

describe('HomeService.getHome - response cache (perf PR 2)', () => {
  function fakeCache() {
    let version = 'v1';
    const generations = new Map<string, number>();
    return {
      version: jest.fn(async () => version),
      localGeneration: (id: string) => generations.get(id) ?? 0,
      setVersion(v: string) {
        version = v;
      },
      bumpLocal(id: string) {
        generations.set(id, (generations.get(id) ?? 0) + 1);
      },
    };
  }
  const figureReads = (m: ReturnType<typeof makeMocks>) =>
    m.prisma.$queryRaw.mock.calls.filter((c) =>
      /AS today_trading/.test(c[0].text),
    ).length;

  it('a second read inside the TTL is served without touching the database', async () => {
    const cache = fakeCache();
    const m = makeMocks({ fold: FOLD_ROW, cache });
    const a = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    const raw = m.prisma.$queryRaw.mock.calls.length;
    const rest = m.prisma.business.findUnique.mock.calls.length;
    const b = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(b).toEqual(a);
    expect(m.prisma.$queryRaw.mock.calls.length).toBe(raw);
    expect(m.prisma.business.findUnique.mock.calls.length).toBe(rest);
  });

  it('a write (a version bump, or an event on this instance) shows on the next read', async () => {
    const cache = fakeCache();
    const m = makeMocks({ fold: FOLD_ROW, cache });
    await m.service.getHome('r-1', {}, R.STAFF, NOW);
    cache.setVersion('v2');
    await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(figureReads(m)).toBe(2);
    cache.bumpLocal('r-1');
    await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(figureReads(m)).toBe(3);
  });

  it('never shares an entry across businesses or between STAFF and managers', async () => {
    const cache = fakeCache();
    const m = makeMocks({
      fold: FOLD_ROW,
      cache,
      features: ['expenses', 'team'],
    });
    const staff = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    const manager = await m.service.getHome('r-1', {}, R.MANAGER, NOW);
    expect(staff.live.approvals).toBeNull();
    expect(manager.live.approvals).toEqual({ pending: 3 });
    await m.service.getHome('r-2', {}, R.STAFF, NOW);
    expect(figureReads(m)).toBe(3);
    const r2 = m.prisma.$queryRaw.mock.calls
      .map((c) => c[0])
      .filter((q) => /AS today_trading/.test(q.text))[2];
    expect(r2.values).toContain('r-2');
    expect(r2.values).not.toContain('r-1');
  });

  it('a home with a failed line is not kept', async () => {
    const cache = fakeCache();
    const m = makeMocks({ fold: FOLD_ROW, cache });
    m.inventory.getReorderSummary.mockRejectedValueOnce(new Error('x'));
    const first = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(first.errors).toHaveLength(1);
    const second = await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(second.errors).toEqual([]);
    expect(figureReads(m)).toBe(2);
  });

  it('no cache when the shared version cannot be read', async () => {
    const cache = fakeCache();
    cache.version.mockResolvedValue('x');
    const m = makeMocks({ fold: FOLD_ROW, cache });
    await m.service.getHome('r-1', {}, R.STAFF, NOW);
    await m.service.getHome('r-1', {}, R.STAFF, NOW);
    expect(figureReads(m)).toBe(2);
  });
});
