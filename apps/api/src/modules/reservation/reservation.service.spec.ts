// AuditLogService comes from the lib/common barrel, which transitively loads
// the ESM-only better-auth dep; stub it so the unit loads in isolation.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
  businessToday: jest.fn().mockResolvedValue('2026-10-07'),
}));

import {
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  canMoveReservation,
  reservationActions,
} from '@ocopus/domain';
import { ReservationService } from './reservation.service';
import { encryptField, decryptField } from 'src/lib/crypto';

type Row = Record<string, any>;

/**
 * In-memory reservations + tables, enough for the service's Prisma surface:
 * conditional `updateMany` (the race guard), `$transaction` with rollback.
 */
const makeDb = (seed: { reservations?: Row[]; tables?: Row[] } = {}) => {
  const db = {
    reservations: (seed.reservations ?? []).map((r) => ({ ...r })),
    tables: (seed.tables ?? []).map((t) => ({ ...t })),
  };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
      return row[k] === v;
    });
  const model = (key: 'reservations' | 'tables') => ({
    findFirst: jest.fn(async ({ where }: any) => {
      const row = db[key].find((r) => matches(r, where));
      if (!row) return null;
      return key === 'reservations'
        ? { ...row, table: db.tables.find((t) => t.id === row.tableId) ?? null }
        : { ...row };
    }),
    findMany: jest.fn(async ({ where }: any) =>
      db[key].filter((r) => matches(r, where)).map((r) => ({ ...r })),
    ),
    count: jest.fn(
      async ({ where }: any) => db[key].filter((r) => matches(r, where)).length,
    ),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `res-${db[key].length + 1}`, ...data };
      db[key].push(row);
      return { ...row, table: null };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = db[key].filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
    delete: jest.fn(async ({ where }: any) => {
      db[key] = db[key].filter((r) => !matches(r, where)) as any;
    }),
  });
  const prisma: any = {
    reservation: model('reservations'),
    table: model('tables'),
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
      const snapshot = JSON.parse(JSON.stringify(db));
      try {
        return await fn(prisma);
      } catch (err) {
        db.reservations = snapshot.reservations;
        db.tables = snapshot.tables;
        throw err;
      }
    }),
  };
  return { db, prisma };
};

const makeService = (seed?: Parameters<typeof makeDb>[0]) => {
  const { db, prisma } = makeDb(seed);
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const events = { emit: jest.fn() };
  const service = new ReservationService(
    prisma as any,
    audit as any,
    events as any,
  );
  return { service, prisma, audit, events, db };
};

const booking = (overrides: Row = {}): Row => ({
  id: 'res-1',
  restaurantId: 'r-1',
  tableId: null,
  customerName: 'Jane Diner',
  partySize: 4,
  reservationDate: '2026-10-07',
  reservationTime: '19:30',
  duration: null,
  status: 'pending',
  ...overrides,
});

const tableRow = (overrides: Row = {}): Row => ({
  id: 't-1',
  restaurantId: 'r-1',
  status: 'available',
  currentSession: null,
  ...overrides,
});

const dto = {
  customerName: 'Jane Diner',
  customerPhone: '+15551234567',
  customerEmail: 'jane@example.com',
  partySize: 2,
  reservationDate: '2026-08-01',
  reservationTime: '19:30',
};

describe('ReservationService — contact PII encryption', () => {
  let saved: { fk?: string; bk?: string };
  beforeAll(() => {
    saved = {
      fk: process.env.FIELD_ENCRYPTION_KEY,
      bk: process.env.BLIND_INDEX_KEY,
    };
    process.env.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.BLIND_INDEX_KEY = 'b'.repeat(48);
  });
  afterAll(() => {
    if (saved.fk !== undefined) process.env.FIELD_ENCRYPTION_KEY = saved.fk;
    else delete process.env.FIELD_ENCRYPTION_KEY;
    if (saved.bk !== undefined) process.env.BLIND_INDEX_KEY = saved.bk;
    else delete process.env.BLIND_INDEX_KEY;
  });

  it('encrypts phone/email on create, leaves name plaintext, returns decrypted', async () => {
    const { service, prisma, audit } = makeService();

    const result = await service.create('r-1', dto as any, 'u-1');

    const written = prisma.reservation.create.mock.calls[0][0].data;
    expect(written.customerName).toBe('Jane Diner'); // not encrypted
    expect(written.customerPhone).not.toBe('+15551234567'); // ciphertext
    expect(decryptField(written.customerPhone)).toBe('+15551234567');
    expect(decryptField(written.customerEmail)).toBe('jane@example.com');

    // API response is decrypted.
    expect(result.customerPhone).toBe('+15551234567');
    expect(result.customerEmail).toBe('jane@example.com');

    // Audit log carries no raw PII (no name/phone/email).
    const details = audit.create.mock.calls[0][5];
    expect(details).toEqual({ reservationDate: '2026-08-01' });
  });

  it('stores null for an absent phone/email', async () => {
    const { service, prisma } = makeService();
    await service.create(
      'r-1',
      { ...dto, customerPhone: undefined, customerEmail: '' } as any,
      'u-1',
    );
    const written = prisma.reservation.create.mock.calls[0][0].data;
    expect(written.customerPhone).toBeNull();
    expect(written.customerEmail).toBeNull();
  });

  it('findById decrypts stored ciphertext', async () => {
    const { service } = makeService({
      reservations: [
        booking({
          customerPhone: encryptField('+15559999999'),
          customerEmail: encryptField('secret@x.com'),
        }),
      ],
    });

    const result = await service.findById('r-1', 'res-1');
    expect(result.customerPhone).toBe('+15559999999');
    expect(result.customerEmail).toBe('secret@x.com');
  });

  it('re-encrypts a changed phone on update (no plaintext downgrade)', async () => {
    const { service, prisma } = makeService({ reservations: [booking()] });

    await service.update('r-1', 'res-1', { customerPhone: '+1444' }, 'u-1');

    const written = prisma.reservation.updateMany.mock.calls[0][0].data;
    expect(written.customerPhone).not.toBe('+1444');
    expect(decryptField(written.customerPhone)).toBe('+1444');
  });
});

describe('RESERVATION_TRANSITIONS (BE-TBL-01, TBL-FR-24)', () => {
  it('covers every status', () => {
    expect(Object.keys(RESERVATION_TRANSITIONS).sort()).toEqual(
      [...RESERVATION_STATUSES].sort(),
    );
  });

  it('offers exactly the PRD actions per status', () => {
    expect(reservationActions('pending')).toEqual([
      'confirm',
      'seat',
      'cancel',
      'no_show',
    ]);
    expect(reservationActions('confirmed')).toEqual([
      'seat',
      'complete',
      'cancel',
      'no_show',
    ]);
    expect(reservationActions('seated')).toEqual(['complete']);
    for (const s of ['completed', 'cancelled', 'no_show']) {
      expect(reservationActions(s)).toEqual([]);
    }
  });

  it('never moves back to pending or out of a final state', () => {
    for (const from of RESERVATION_STATUSES) {
      expect(canMoveReservation(from, 'pending')).toBe(false);
    }
    expect(canMoveReservation('completed', 'no_show')).toBe(false);
    expect(canMoveReservation('nonsense', 'confirmed')).toBe(false);
  });
});

describe('ReservationService — status moves', () => {
  // Every (from, to) pair through PATCH: allowed moves land, the rest 400.
  const pairs = RESERVATION_STATUSES.flatMap((from) =>
    RESERVATION_STATUSES.filter((to) => to !== from).map(
      (to) => [from, to] as const,
    ),
  );

  it.each(pairs)('PATCH %s → %s follows the table', async (from, to) => {
    const { service, db } = makeService({
      reservations: [booking({ status: from })],
    });
    const call = service.update(
      'r-1',
      'res-1',
      { status: to } as any,
      'u-1',
      'Asha',
    );
    if (canMoveReservation(from, to)) {
      const result = await call;
      expect(result.status).toBe(to);
      expect(db.reservations[0].status).toBe(to);
    } else {
      await expect(call).rejects.toMatchObject({
        response: {
          code: 'RESERVATION_INVALID_TRANSITION',
          details: { from, to },
        },
      });
      expect(db.reservations[0].status).toBe(from);
    }
  });

  it('refuses an illegal move before writing any other field', async () => {
    const { service, prisma } = makeService({
      reservations: [booking({ status: 'completed' })],
    });
    await expect(
      service.update(
        'r-1',
        'res-1',
        { status: 'no_show', notes: 'x' } as any,
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'RESERVATION_INVALID_TRANSITION' },
    });
    expect(prisma.reservation.updateMany).not.toHaveBeenCalled();
  });

  it('stamps the timestamp and the cancellation reason', async () => {
    const { service, db } = makeService({ reservations: [booking()] });
    await service.cancel('r-1', 'res-1', 'u-1', 'Guest called');
    expect(db.reservations[0]).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'Guest called',
    });
    expect(db.reservations[0].cancelledAt).toBeInstanceOf(Date);
  });

  it('no-show from confirmed works; from completed is refused', async () => {
    const ok = makeService({
      reservations: [booking({ status: 'confirmed' })],
    });
    await ok.service.markNoShow('r-1', 'res-1', 'u-1');
    expect(ok.db.reservations[0].status).toBe('no_show');

    const done = makeService({
      reservations: [booking({ status: 'completed' })],
    });
    await expect(
      done.service.markNoShow('r-1', 'res-1', 'u-1'),
    ).rejects.toMatchObject({
      response: { code: 'RESERVATION_INVALID_TRANSITION' },
    });
  });

  it('a concurrent change loses with 409 RESERVATION_STATUS_CONFLICT', async () => {
    const { service, prisma, db } = makeService({ reservations: [booking()] });
    // Another device cancels between our read and our write.
    prisma.reservation.updateMany.mockImplementationOnce(async () => {
      db.reservations[0].status = 'cancelled';
      return { count: 0 };
    });
    await expect(service.confirm('r-1', 'res-1', 'u-1')).rejects.toMatchObject({
      response: { code: 'RESERVATION_STATUS_CONFLICT' },
    });
    // The move now runs in a transaction (CX11: with its outbox row), which
    // the mock rolls back, simulated concurrent write included: what matters
    // is that ours never landed.
    expect(db.reservations[0].status).not.toBe('confirmed');
  });

  it('every write is scoped to the business', async () => {
    const { service, prisma } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [tableRow({ status: 'reserved' })],
    });
    await service.complete('r-1', 'res-1', 'u-1');
    for (const [arg] of [
      ...prisma.reservation.updateMany.mock.calls,
      ...prisma.table.updateMany.mock.calls,
      ...prisma.reservation.findFirst.mock.calls,
      ...prisma.table.findFirst.mock.calls,
    ]) {
      expect(arg.where.restaurantId).toBe('r-1');
    }
  });

  it("another business's reservation is not found", async () => {
    const { service } = makeService({
      reservations: [booking({ restaurantId: 'r-2' })],
    });
    await expect(service.confirm('r-1', 'res-1', 'u-1')).rejects.toThrow(
      'not found',
    );
  });
});

describe('ReservationService — seat starts the table session (BE-TBL-01)', () => {
  it('seats the booking and occupies the table with a linked, order-less session', async () => {
    const { service, db, events } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [tableRow({ status: 'reserved' })],
    });

    const result = await service.seat('r-1', 'res-1', 'u-1', undefined, 'Asha');

    expect(result.status).toBe('seated');
    expect(db.reservations[0].seatedAt).toBeInstanceOf(Date);
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      source: 'reservation',
      reservationId: 'res-1',
      customerCount: 4,
      staffId: 'u-1',
      staffName: 'Asha',
    });
    expect(db.tables[0].currentSession.orderId).toBeUndefined();
    expect(events.emit).toHaveBeenCalledWith(
      'table.updated',
      expect.objectContaining({
        businessId: 'r-1',
        tableId: 't-1',
        status: 'occupied',
      }),
    );
  });

  it('seats at a different table and frees the assigned one', async () => {
    const { service, db } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [
        tableRow({ id: 't-1', status: 'reserved' }),
        tableRow({ id: 't-2', status: 'available' }),
      ],
    });
    await service.seat('r-1', 'res-1', 'u-1', 't-2');
    expect(db.reservations[0].tableId).toBe('t-2');
    expect(db.tables.find((t) => t.id === 't-2')!.status).toBe('occupied');
    // No other booking holds t-1 today.
    expect(db.tables.find((t) => t.id === 't-1')!.status).toBe('available');
  });

  it('an occupied table is 409 TABLE_NOT_AVAILABLE and the booking stays put', async () => {
    const { service, db } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [
        tableRow({ status: 'occupied', currentSession: { orderId: 'o-9' } }),
      ],
    });
    await expect(service.seat('r-1', 'res-1', 'u-1')).rejects.toMatchObject({
      response: {
        code: 'TABLE_NOT_AVAILABLE',
        details: { status: 'occupied' },
      },
    });
    // The transaction rolled back the reservation write.
    expect(db.reservations[0].status).toBe('confirmed');
    expect(db.tables[0].currentSession).toEqual({ orderId: 'o-9' });
  });

  it('two hosts seating the same table: the second gets 409, nothing changes for it', async () => {
    const { service, db, prisma } = makeService({
      reservations: [
        booking({ status: 'confirmed', tableId: 't-1' }),
        booking({ id: 'res-2', status: 'confirmed', reservationTime: '22:00' }),
      ],
      tables: [tableRow({ status: 'available' })],
    });
    // The other host seats t-1 between our read and our write.
    const realUpdate = prisma.table.updateMany.getMockImplementation();
    prisma.table.updateMany.mockImplementationOnce(async (args: any) => {
      db.tables[0].status = 'occupied';
      return realUpdate(args);
    });
    await expect(
      service.seat('r-1', 'res-2', 'u-1', 't-1'),
    ).rejects.toMatchObject({ response: { code: 'TABLE_NOT_AVAILABLE' } });
    expect(db.reservations[1].status).toBe('confirmed');
  });

  it('seating twice is an invalid transition', async () => {
    const { service } = makeService({
      reservations: [booking({ status: 'seated', tableId: 't-1' })],
      tables: [tableRow({ status: 'occupied' })],
    });
    await expect(service.seat('r-1', 'res-1', 'u-1')).rejects.toMatchObject({
      response: { code: 'RESERVATION_INVALID_TRANSITION' },
    });
  });

  it('PATCH status seated takes the same path, at the given table', async () => {
    const { service, db } = makeService({
      reservations: [booking({ status: 'pending' })],
      tables: [tableRow({ id: 't-3' })],
    });
    await service.update(
      'r-1',
      'res-1',
      { status: 'seated', tableId: 't-3' } as any,
      'u-1',
    );
    expect(db.reservations[0]).toMatchObject({
      status: 'seated',
      tableId: 't-3',
    });
    expect(db.tables[0].status).toBe('occupied');
  });

  it('without any table it only marks the booking seated', async () => {
    const { service, db, prisma } = makeService({
      reservations: [booking({ status: 'confirmed' })],
    });
    await service.seat('r-1', 'res-1', 'u-1');
    expect(db.reservations[0].status).toBe('seated');
    expect(prisma.table.updateMany).not.toHaveBeenCalled();
  });
});

describe('ReservationService — table hold', () => {
  it('confirming a booking for today holds its table', async () => {
    const { service, db } = makeService({
      reservations: [booking({ tableId: 't-1' })],
      tables: [tableRow()],
    });
    await service.confirm('r-1', 'res-1', 'u-1');
    expect(db.tables[0].status).toBe('reserved');
  });

  it('cancelling the last booking releases a reserved table', async () => {
    const { service, db } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [tableRow({ status: 'reserved' })],
    });
    await service.cancel('r-1', 'res-1', 'u-1');
    expect(db.tables[0].status).toBe('available');
  });

  it('never touches an occupied table', async () => {
    const { service, db } = makeService({
      reservations: [booking({ status: 'confirmed', tableId: 't-1' })],
      tables: [tableRow({ status: 'occupied' })],
    });
    await service.cancel('r-1', 'res-1', 'u-1');
    expect(db.tables[0].status).toBe('occupied');
  });
});

describe('ReservationService — list (BE-TBL-02)', () => {
  const list = async (params: Row) => {
    const { service, prisma } = makeService();
    prisma.reservation.findMany.mockResolvedValue([]);
    prisma.reservation.count.mockResolvedValue(0);
    const result = await service.findAll('r-1', params);
    return { args: prisma.reservation.findMany.mock.calls[0][0], result };
  };

  it('defaults to ascending date then time, scoped to the business', async () => {
    const { args, result } = await list({});
    expect(args.where).toEqual({ restaurantId: 'r-1' });
    expect(args.orderBy).toEqual([
      { reservationDate: 'asc' },
      { reservationTime: 'asc' },
      { createdAt: 'asc' },
    ]);
    expect(result).toMatchObject({ total: 0, limit: 20, offset: 0 });
  });

  it('sorts descending for past views', async () => {
    const { args } = await list({ endDate: '2026-10-06', sort: 'desc' });
    expect(args.orderBy[0]).toEqual({ reservationDate: 'desc' });
    expect(args.where.reservationDate).toEqual({ lte: '2026-10-06' });
  });

  it('filters several statuses and one table', async () => {
    const { args } = await list({
      status: ['pending', 'confirmed'],
      tableId: 't-1',
    });
    expect(args.where.status).toEqual({ in: ['pending', 'confirmed'] });
    expect(args.where.tableId).toBe('t-1');
  });

  it('upcoming from now: later days, or today from fromTime', async () => {
    const { args } = await list({ startDate: '2026-10-07', fromTime: '18:00' });
    expect(args.where.reservationDate).toEqual({ gte: '2026-10-07' });
    expect(args.where.OR).toEqual([
      { reservationDate: { gt: '2026-10-07' } },
      { reservationDate: '2026-10-07', reservationTime: { gte: '18:00' } },
    ]);
  });

  it('pages with the given limit and offset', async () => {
    const { args, result } = await list({ limit: 50, offset: 100 });
    expect(args).toMatchObject({ take: 50, skip: 100 });
    expect(result).toMatchObject({ limit: 50, offset: 100 });
  });
});
