/**
 * `table.service.ts` reaches `src/lib/common` (via ReservationService), whose
 * decorator barrel re-exports `@thallesp/nestjs-better-auth` — an ESM-only
 * package ts-jest cannot downlevel to CJS. Same stub as
 * `business.service.spec.ts`; the decorators are metadata-only and unreachable
 * from the paths under test.
 */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

// Same reason — the guards barrel pulls in `better-auth/node`, also ESM-only.
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { Test } from '@nestjs/testing';
import { TableService } from './table.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuditLogService } from 'src/lib/common';

const makePrismaMock = () => ({
  table: {
    findMany: jest.fn(),
  },
  order: {
    findMany: jest.fn(),
    groupBy: jest.fn().mockResolvedValue([]),
  },
  business: {
    findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }),
  },
});

function table(overrides: Record<string, unknown> = {}) {
  return {
    id: 't-1',
    businessId: 'r-1',
    tableNumber: 'T-01',
    displayName: 'T-01',
    capacity: 4,
    status: 'available',
    currentSession: null,
    ...overrides,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    orderId: 'o-1',
    orderNumber: 'ORD-001',
    startedAt: '2026-07-20T10:00:00.000Z',
    customerCount: 2,
    ...overrides,
  };
}

/**
 * `currentSession` is a Prisma JSON column, so it arrives as `JsonValue`.
 * Narrow it once here rather than casting at every assertion.
 */
function sessionOf(row: { currentSession: unknown }) {
  return row.currentSession as {
    orderId: string;
    orderNumber: string;
    startedAt: string;
    customerCount?: number;
    staffName?: string;
    currentTotal: number | null;
    itemCount: number;
  };
}

/** After `session()`'s start: the seated party's bills. */
const AFTER = new Date('2026-07-20T10:05:00.000Z');

describe('TableService — live session totals', () => {
  let service: TableService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(async () => {
    prisma = makePrismaMock();

    const moduleRef = await Test.createTestingModule({
      providers: [
        TableService,
        { provide: PrismaService, useValue: prisma },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: AuditLogService, useValue: { create: jest.fn() } },
      ],
    }).compile();

    service = moduleRef.get(TableService);
  });

  it('attaches the running bill (balance due) to an occupied table', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: '1240.50',
        items: [{}, {}, {}],
      },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result)).toMatchObject({
      orderId: 'o-1',
      orderNumber: 'ORD-001',
      currentTotal: 1240.5,
      itemCount: 3,
      openOrderCount: 1,
    });
  });

  it('sums the balance due over every open order on the table (QA P1-3)', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      // The first round, part paid; a second round; one paid in full.
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: '300.00',
        items: [{}, {}],
      },
      {
        id: 'o-y',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: '200.50',
        items: [{}, { status: 'cancelled' }],
      },
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: '0.00',
        items: [{}],
      },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result)).toMatchObject({
      currentTotal: 500.5,
      itemCount: 4,
      openOrderCount: 3,
    });
    const where = prisma.order.findMany.mock.calls[0][0].where;
    // Only accepted open orders count: never a closed or cancelled bill.
    expect([...where.status.in].sort()).toEqual(
      ['active', 'preparing', 'ready', 'serving'].sort(),
    );
    expect(where.deletedAt).toBeNull();
  });

  it('CQ-23 (PD-14): every open bill settled reads as paid ("Paid · Clear table")', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', createdAt: AFTER, tableId: 't-1', balanceDue: '0.00', items: [{}] },
    ]);
    const [result] = await service.findAll('r-1');
    expect(sessionOf(result)).toMatchObject({ currentTotal: 0, paid: true });
  });

  it('CQ-23 (PD-14): money still due is not paid', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', createdAt: AFTER, tableId: 't-1', balanceDue: '10.00', items: [{}] },
    ]);
    const [result] = await service.findAll('r-1');
    expect(sessionOf(result)).toMatchObject({ paid: false });
  });

  it('CQ-23 (PD-14): the named bill closed paid (it closed by itself): paid, table kept', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany
      .mockResolvedValueOnce([]) // no open bill
      .mockResolvedValueOnce([{ id: 'o-1' }]); // closed paid
    const [result] = await service.findAll('r-1');
    expect(sessionOf(result)).toMatchObject({
      currentTotal: 0,
      openOrderCount: 0,
      paid: true,
    });
    const closedWhere = prisma.order.findMany.mock.calls[1][0].where;
    expect(closedWhere).toMatchObject({
      businessId: 'r-1',
      id: { in: ['o-1'] },
      status: 'completed',
      paymentStatus: { in: ['paid', 'partially_refunded'] },
    });
  });

  it('CQ-23: a named bill that did not close paid stays unknown (null), not paid', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const [result] = await service.findAll('r-1');
    expect(sessionOf(result)).toMatchObject({ currentTotal: null, paid: false });
  });

  it('leaves available tables untouched and skips the order query entirely', async () => {
    prisma.table.findMany.mockResolvedValue([table(), table({ id: 't-2' })]);

    const result = await service.findAll('r-1');

    expect(result.every((t) => t.currentSession === null)).toBe(true);
    // No sessions means no ids to resolve — the join must not run at all.
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('leaves out a bill an earlier party left open (QA P1-4 confirmUnpaid)', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({
        status: 'occupied',
        currentSession: session({ orderId: 'o-new' }),
      }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      // The previous party's unpaid bill, from before this session started.
      {
        id: 'o-old',
        createdAt: new Date('2026-07-20T08:00:00.000Z'),
        tableId: 't-1',
        balanceDue: '900.00',
        items: [{}],
      },
      {
        id: 'o-new',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: '120.00',
        items: [{}],
      },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result)).toMatchObject({
      currentTotal: 120,
      openOrderCount: 1,
    });
  });

  it('issues one batched query for the whole floor', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ id: 't-1', status: 'occupied', currentSession: session() }),
      table({ id: 't-2', status: 'occupied', currentSession: session() }),
      table({
        id: 't-3',
        status: 'occupied',
        currentSession: session({ orderId: 'o-2', orderNumber: 'ORD-002' }),
      }),
      table({ id: 't-4' }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: 100,
        items: [{}],
      },
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-2',
        balanceDue: 40,
        items: [{}],
      },
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-3',
        balanceDue: 250,
        items: [{}, {}],
      },
    ]);

    const result = await service.findAll('r-1');

    expect(prisma.order.findMany).toHaveBeenCalledTimes(1);
    const where = prisma.order.findMany.mock.calls[0][0].where;
    // Only seated tables are looked up.
    expect([...where.tableId.in].sort()).toEqual(['t-1', 't-2', 't-3']);

    expect(sessionOf(result[0]).currentTotal).toBe(100);
    expect(sessionOf(result[1]).currentTotal).toBe(40);
    expect(sessionOf(result[2]).currentTotal).toBe(250);
    expect(result[3].currentSession).toBeNull();
  });

  it('counts QR orders waiting for approval per table, free tables included (CQ-12)', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ id: 't-1' }),
      table({ id: 't-2', status: 'occupied', currentSession: session() }),
      table({ id: 't-3' }),
    ]);
    prisma.order.findMany.mockResolvedValue([]);
    prisma.order.groupBy.mockResolvedValue([
      { tableId: 't-1', _count: { _all: 2 } },
      { tableId: 't-2', _count: { _all: 1 } },
    ]);

    const result = await service.findAll('r-1');

    expect(prisma.order.groupBy).toHaveBeenCalledTimes(1);
    const args = prisma.order.groupBy.mock.calls[0][0];
    // Tenant-scoped and limited to this floor's tables and waiting orders.
    expect(args.where).toMatchObject({
      businessId: 'r-1',
      deletedAt: null,
      status: 'pending_approval',
    });
    expect([...args.where.tableId.in].sort()).toEqual(['t-1', 't-2', 't-3']);
    expect(result.map((t) => t.awaitingApproval)).toEqual([2, 1, 0]);
    // A free table stays free: the order isn't accepted yet.
    expect(result[0].status).toBe('available');
  });

  it('skips the waiting-orders lookup for a floor with no tables', async () => {
    prisma.table.findMany.mockResolvedValue([]);

    await expect(service.findAll('r-1')).resolves.toEqual([]);
    expect(prisma.order.groupBy).not.toHaveBeenCalled();
  });

  it('scopes the order lookup by restaurantId', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([]);

    await service.findAll('r-1');

    expect(prisma.order.findMany.mock.calls[0][0].where.businessId).toBe(
      'r-1',
    );
  });

  it('reports null — not zero — when the order cannot be resolved', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    // Order deleted, or belongs to another restaurant and was filtered out.
    prisma.order.findMany.mockResolvedValue([]);

    const [result] = await service.findAll('r-1');

    // Zero would read as "nothing owed"; null says "unknown", which is the truth.
    expect(sessionOf(result).currentTotal).toBeNull();
    expect(sessionOf(result).itemCount).toBe(0);
  });

  it('a party seated with no order yet gets no running bill', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({
        status: 'occupied',
        currentSession: { startedAt: 'x', source: 'waitlist' },
      }),
    ]);
    prisma.order.findMany.mockResolvedValue([]);

    const [result] = await service.findAll('r-1');

    expect(result.currentSession).toEqual({
      startedAt: 'x',
      source: 'waitlist',
    });
  });

  it('preserves the snapshot fields it did not compute', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({
        status: 'occupied',
        currentSession: session({ staffName: 'Ana' }),
      }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: 10,
        items: [],
      },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result)).toMatchObject({
      startedAt: '2026-07-20T10:00:00.000Z',
      customerCount: 2,
      staffName: 'Ana',
    });
  });

  it('attaches totals on the status-filtered path too', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      {
        id: 'o-x',
        createdAt: AFTER,
        tableId: 't-1',
        balanceDue: 42,
        items: [{}],
      },
    ]);

    const [result] = await service.findByStatus('r-1', 'occupied');

    expect(sessionOf(result).currentTotal).toBe(42);
  });
});

describe('businessToday (BE-DR-08)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { businessToday } = require('src/lib/common/utils/business-today.util');
  const prismaWith = (timezone: string | null) => ({
    business: { findUnique: jest.fn().mockResolvedValue({ timezone }) },
  });

  it('is the business calendar day, not the server UTC day', async () => {
    // 20:00 UTC on the 5th is 01:30 on the 6th in India.
    const late = new Date('2026-10-05T20:00:00.000Z');
    expect(await businessToday(prismaWith('Asia/Kolkata'), 'r-1', late)).toBe(
      '2026-10-06',
    );
    expect(await businessToday(prismaWith('UTC'), 'r-1', late)).toBe(
      '2026-10-05',
    );
  });

  it('falls back to UTC for a missing or unknown zone', async () => {
    const t = new Date('2026-10-05T20:00:00.000Z');
    expect(await businessToday(prismaWith(null), 'r-1', t)).toBe('2026-10-05');
    expect(await businessToday(prismaWith('Mars/Base'), 'r-1', t)).toBe(
      '2026-10-05',
    );
  });

  it('GET /tables filters reservations by that day, inside the tenant', async () => {
    const prisma = makePrismaMock();
    prisma.table.findMany.mockResolvedValue([]);
    const service = new TableService(
      prisma as unknown as PrismaService,
      { create: jest.fn() } as unknown as AuditLogService,
      { emit: jest.fn() } as unknown as EventEmitter2,
    );
    jest.useFakeTimers().setSystemTime(new Date('2026-10-05T20:00:00.000Z'));
    try {
      await service.findAll('r-1');
    } finally {
      jest.useRealTimers();
    }
    const where =
      prisma.table.findMany.mock.calls[0][0].include.reservations.where;
    expect(where).toMatchObject({
      businessId: 'r-1',
      reservationDate: '2026-10-06',
    });
    expect(prisma.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'r-1' },
      select: { timezone: true },
    });
  });
});

describe('TableService — sessions (BE-TBL-06, BE-TBL-03)', () => {
  type Row = Record<string, any>;
  const setup = (
    seed: { tables?: Row[]; reservations?: Row[]; orders?: Row[] } = {},
  ) => {
    const db = {
      tables: (seed.tables ?? []).map((t) => ({ ...t })),
      reservations: (seed.reservations ?? []).map((r) => ({ ...r })),
      orders: (seed.orders ?? []).map((o) => ({ ...o })),
    };
    const matches = (row: Row, where: Row = {}) =>
      Object.entries(where).every(([k, v]) =>
        v && typeof v === 'object' && 'in' in v
          ? (v.in as unknown[]).includes(row[k])
          : row[k] === v,
      );
    const model = (key: 'tables' | 'reservations') => ({
      findFirst: jest.fn(async ({ where }: any) => {
        const row = db[key].find((r) => matches(r, where));
        return row ? { ...row } : null;
      }),
      count: jest.fn(
        async ({ where }: any) =>
          db[key].filter((r) => matches(r, where)).length,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = db[key].filter((r) => matches(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = db[key].find((r) => matches(r, where));
        if (!row) throw new Error('not found');
        Object.assign(row, data);
        return { ...row };
      }),
    });
    const prisma: any = {
      table: model('tables'),
      reservation: model('reservations'),
      // Unpaid open orders on the table (QA P1-4).
      order: {
        findMany: jest.fn(async ({ where }: any) =>
          db.orders.filter(
            (o) =>
              o.businessId === where.businessId &&
              o.tableId === where.tableId &&
              (where.status.in as string[]).includes(o.status) &&
              Number(o.balanceDue) > where.balanceDue.gt,
          ),
        ),
      },
      business: {
        findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
        const snapshot = JSON.parse(JSON.stringify(db));
        try {
          return await fn(prisma);
        } catch (err) {
          Object.assign(db, snapshot);
          throw err;
        }
      }),
    };
    const events = { emit: jest.fn() };
    const audit = { create: jest.fn() };
    const service = new TableService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditLogService,
      events as unknown as EventEmitter2,
    );
    return { service, db, prisma, events, audit };
  };

  const t = (overrides: Row = {}): Row => ({
    id: 't-1',
    businessId: 'r-1',
    tableNumber: 'T1',
    status: 'available',
    currentSession: null,
    ...overrides,
  });

  it('starts a session with no order (the first order attaches later)', async () => {
    const { service, db, events } = setup({ tables: [t()] });
    await service.startSession(
      'r-1',
      't-1',
      { customerCount: 2 },
      'u-1',
      'Asha',
    );
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      source: 'manual',
      customerCount: 2,
      staffName: 'Asha',
    });
    expect(db.tables[0].currentSession.orderId).toBeUndefined();
    expect(events.emit).toHaveBeenCalledWith(
      'table.updated',
      expect.objectContaining({
        businessId: 'r-1',
        tableId: 't-1',
        status: 'occupied',
        reason: 'session_started',
      }),
    );
  });

  it("a reserved table seats today's booking and links it on the session", async () => {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    const { service, db } = setup({
      tables: [t({ status: 'reserved' })],
      reservations: [
        {
          id: 'res-1',
          businessId: 'r-1',
          tableId: 't-1',
          reservationDate: today,
          reservationTime: '19:00',
          status: 'confirmed',
        },
      ],
    });
    await service.startSession('r-1', 't-1', {}, 'u-1', 'Asha');
    expect(db.reservations[0].status).toBe('seated');
    expect(db.tables[0].currentSession.reservationId).toBe('res-1');
  });

  it('an occupied table is 409 TABLE_NOT_AVAILABLE, never a second session', async () => {
    const { service, db } = setup({
      tables: [t({ status: 'occupied', currentSession: { orderId: 'o-1' } })],
    });
    await expect(
      service.startSession('r-1', 't-1', {}, 'u-1', 'Asha'),
    ).rejects.toMatchObject({
      response: {
        code: 'TABLE_NOT_AVAILABLE',
        details: { status: 'occupied' },
      },
    });
    expect(db.tables[0].currentSession).toEqual({ orderId: 'o-1' });
  });

  it('loses a race to another device with 409', async () => {
    const { service, db, prisma } = setup({ tables: [t()] });
    prisma.table.updateMany.mockImplementationOnce(async () => {
      db.tables[0].status = 'occupied';
      return { count: 0 };
    });
    await expect(
      service.startSession('r-1', 't-1', {}, 'u-1', 'Asha'),
    ).rejects.toMatchObject({ response: { code: 'TABLE_NOT_AVAILABLE' } });
  });

  it("another business's table is not found", async () => {
    const { service } = setup({ tables: [t({ businessId: 'r-2' })] });
    await expect(
      service.startSession('r-1', 't-1', {}, 'u-1', 'Asha'),
    ).rejects.toThrow('Table not found');
  });

  it('a status change away from occupied clears the session, conditionally', async () => {
    const { service, db, prisma } = setup({
      tables: [t({ status: 'occupied', currentSession: { startedAt: 'x' } })],
    });
    await service.updateStatus('r-1', 't-1', { status: 'maintenance' }, 'u-1');
    expect(db.tables[0].status).toBe('maintenance');
    expect(db.tables[0].currentSession).not.toEqual({ startedAt: 'x' });
    expect(prisma.table.updateMany.mock.calls[0][0].where).toEqual({
      id: 't-1',
      businessId: 'r-1',
      status: 'occupied',
    });
  });

  it('ending a session emits the new status', async () => {
    const { service, events } = setup({
      tables: [t({ status: 'occupied', currentSession: { startedAt: 'x' } })],
    });
    await service.endSession('r-1', 't-1', 'u-1');
    expect(events.emit).toHaveBeenCalledWith(
      'table.updated',
      expect.objectContaining({
        status: 'available',
        reason: 'session_ended',
      }),
    );
  });

  describe('an unpaid bill on the table (QA P1-4)', () => {
    const occupied = () =>
      t({ status: 'occupied', currentSession: { orderId: 'o-1' } });
    const unpaid = (extra: Row = {}) => ({
      id: 'o-1',
      businessId: 'r-1',
      tableId: 't-1',
      orderNumber: 'ORD-1',
      dailyNumber: 7,
      status: 'serving',
      balanceDue: '450.00',
      ...extra,
    });

    it('STAFF can not end it: 403, the table stays occupied', async () => {
      const { service, db } = setup({
        tables: [occupied()],
        orders: [unpaid()],
      });
      await expect(
        service.endSession('r-1', 't-1', 'u-1', {
          role: 'staff',
          confirmUnpaid: true,
        }),
      ).rejects.toMatchObject({
        response: {
          code: 'TABLE_SESSION_UNPAID_REQUIRES_MANAGER',
          details: { unpaidOrderCount: 1 },
        },
      });
      expect(db.tables[0].status).toBe('occupied');
    });

    it('a MANAGER is asked to confirm first (409 listing the bills)', async () => {
      const { service, db } = setup({
        tables: [occupied()],
        orders: [unpaid()],
      });
      await expect(
        service.endSession('r-1', 't-1', 'u-1', { role: 'manager' }),
      ).rejects.toMatchObject({
        response: {
          code: 'TABLE_SESSION_UNPAID',
          details: {
            unpaidOrders: [{ id: 'o-1', orderNumber: 'ORD-1', dailyNumber: 7 }],
          },
        },
      });
      expect(db.tables[0].status).toBe('occupied');
    });

    it('a MANAGER who confirms ends it; the audit names the bills left open', async () => {
      const { service, db, audit } = setup({
        tables: [occupied()],
        orders: [unpaid()],
      });
      await service.endSession('r-1', 't-1', 'u-1', {
        role: 'manager',
        confirmUnpaid: true,
      });
      expect(db.tables[0].status).toBe('available');
      expect(audit.create).toHaveBeenCalledWith(
        'r-1',
        'u-1',
        'END_SESSION',
        'table',
        't-1',
        expect.objectContaining({ endedWithUnpaidOrders: ['ORD-1'] }),
      );
    });

    it('STAFF can not free it through the status route either', async () => {
      const { service, db } = setup({
        tables: [occupied()],
        orders: [unpaid()],
      });
      await expect(
        service.updateStatus(
          'r-1',
          't-1',
          { status: 'available' } as never,
          'u-1',
          'staff',
        ),
      ).rejects.toMatchObject({
        response: { code: 'TABLE_SESSION_UNPAID_REQUIRES_MANAGER' },
      });
      expect(db.tables[0].status).toBe('occupied');
      // A manager setting the status is the confirmation.
      await service.updateStatus(
        'r-1',
        't-1',
        { status: 'maintenance' } as never,
        'u-2',
        'manager',
      );
      expect(db.tables[0].status).toBe('maintenance');
    });

    it('a paid bill (or none) never asks', async () => {
      const { service, db } = setup({
        tables: [occupied()],
        orders: [unpaid({ balanceDue: '0.00' })],
      });
      await service.endSession('r-1', 't-1', 'u-1', { role: 'staff' });
      expect(db.tables[0].status).toBe('available');
    });

    it('goes back to reserved when a booking still holds the table today (QA P1-1)', async () => {
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
      }).format(new Date());
      const { service, db } = setup({
        tables: [occupied()],
        reservations: [
          {
            id: 'res-1',
            businessId: 'r-1',
            tableId: 't-1',
            reservationDate: today,
            reservationTime: '23:30',
            status: 'confirmed',
          },
        ],
      });
      await service.endSession('r-1', 't-1', 'u-1', { role: 'staff' });
      expect(db.tables[0].status).toBe('reserved');
    });
  });
});
