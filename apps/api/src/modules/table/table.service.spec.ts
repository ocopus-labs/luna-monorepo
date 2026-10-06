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
import { ReservationService } from '../reservation/reservation.service';
import { AuditLogService } from 'src/lib/common';

const makePrismaMock = () => ({
  table: {
    findMany: jest.fn(),
  },
  order: {
    findMany: jest.fn(),
  },
  restaurant: {
    findUnique: jest.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }),
  },
});

function table(overrides: Record<string, unknown> = {}) {
  return {
    id: 't-1',
    restaurantId: 'r-1',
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

describe('TableService — live session totals', () => {
  let service: TableService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(async () => {
    prisma = makePrismaMock();

    const moduleRef = await Test.createTestingModule({
      providers: [
        TableService,
        { provide: PrismaService, useValue: prisma },
        { provide: ReservationService, useValue: {} },
        { provide: AuditLogService, useValue: { create: jest.fn() } },
      ],
    }).compile();

    service = moduleRef.get(TableService);
  });

  it('attaches the live order total to an occupied table', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', pricing: { total: 1240.5 }, items: [{}, {}, {}] },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result)).toMatchObject({
      orderId: 'o-1',
      orderNumber: 'ORD-001',
      currentTotal: 1240.5,
      itemCount: 3,
    });
  });

  it('leaves available tables untouched and skips the order query entirely', async () => {
    prisma.table.findMany.mockResolvedValue([table(), table({ id: 't-2' })]);

    const result = await service.findAll('r-1');

    expect(result.every((t) => t.currentSession === null)).toBe(true);
    // No sessions means no ids to resolve — the join must not run at all.
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('issues one batched query for the whole floor, deduping a shared bill', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ id: 't-1', status: 'occupied', currentSession: session() }),
      // Two tables merged onto one bill — the id must not be fetched twice.
      table({ id: 't-2', status: 'occupied', currentSession: session() }),
      table({
        id: 't-3',
        status: 'occupied',
        currentSession: session({ orderId: 'o-2', orderNumber: 'ORD-002' }),
      }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', pricing: { total: 100 }, items: [{}] },
      { id: 'o-2', pricing: { total: 250 }, items: [{}, {}] },
    ]);

    const result = await service.findAll('r-1');

    expect(prisma.order.findMany).toHaveBeenCalledTimes(1);
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.id.in).toHaveLength(2);
    expect([...where.id.in].sort()).toEqual(['o-1', 'o-2']);

    expect(sessionOf(result[0]).currentTotal).toBe(100);
    expect(sessionOf(result[1]).currentTotal).toBe(100);
    expect(sessionOf(result[2]).currentTotal).toBe(250);
  });

  it('scopes the order lookup by restaurantId', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([]);

    await service.findAll('r-1');

    expect(prisma.order.findMany.mock.calls[0][0].where.restaurantId).toBe(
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

  it('reports null when pricing.total is missing or non-numeric', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({ status: 'occupied', currentSession: session() }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', pricing: { total: '1240.50' }, items: [] },
    ]);

    const [result] = await service.findAll('r-1');

    expect(sessionOf(result).currentTotal).toBeNull();
  });

  it('preserves the snapshot fields it did not compute', async () => {
    prisma.table.findMany.mockResolvedValue([
      table({
        status: 'occupied',
        currentSession: session({ staffName: 'Ana' }),
      }),
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', pricing: { total: 10 }, items: [] },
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
      { id: 'o-1', pricing: { total: 42 }, items: [{}] },
    ]);

    const [result] = await service.findByStatus('r-1', 'occupied');

    expect(sessionOf(result).currentTotal).toBe(42);
  });
});

describe('businessToday (BE-DR-08)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { businessToday } = require('src/lib/common/utils/business-today.util');
  const prismaWith = (timezone: string | null) => ({
    restaurant: { findUnique: jest.fn().mockResolvedValue({ timezone }) },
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
      {} as ReservationService,
      { create: jest.fn() } as unknown as AuditLogService,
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
      restaurantId: 'r-1',
      reservationDate: '2026-10-06',
    });
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'r-1' },
      select: { timezone: true },
    });
  });
});
