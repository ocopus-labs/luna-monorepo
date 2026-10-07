jest.mock('better-auth/node', () => ({
  fromNodeHeaders: (h: unknown) => h,
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import {
  WAITLIST_STATUSES,
  WAITLIST_TRANSITIONS,
  canMoveWaitlistEntry,
  waitlistActions,
} from '@ocopus/domain';
import { WaitlistService } from './waitlist.service';

type Row = Record<string, any>;

const makeDb = (seed: {
  entries?: Row[];
  tables?: Row[];
  features?: string[];
}) => {
  const db = {
    entries: (seed.entries ?? []).map((r) => ({ ...r })),
    tables: (seed.tables ?? []).map((t) => ({ ...t })),
  };
  const matches = (row: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
      if (v && typeof v === 'object') return true; // ranges: not exercised
      return row[k] === v;
    });
  const model = (key: 'entries' | 'tables') => ({
    findFirst: jest.fn(async ({ where }: any) => {
      const row = db[key].find((r) => matches(r, where));
      return row ? { ...row } : null;
    }),
    findMany: jest.fn(async ({ where }: any = {}) =>
      db[key]
        .filter((r) => matches(r, where))
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map((r) => ({ ...r })),
    ),
    count: jest.fn(
      async ({ where }: any) => db[key].filter((r) => matches(r, where)).length,
    ),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = db[key].filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
  });
  const prisma: any = {
    waitlistEntry: model('entries'),
    table: model('tables'),
    restaurant: {
      findUnique: jest.fn(async () => ({
        enabledFeatures: seed.features ?? ['tables', 'reservations'],
      })),
    },
    $transaction: jest.fn(async (arg: any) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      const snapshot = JSON.parse(JSON.stringify(db));
      try {
        return await arg(prisma);
      } catch (err) {
        db.entries = snapshot.entries;
        db.tables = snapshot.tables;
        throw err;
      }
    }),
  };
  return { db, prisma };
};

const entry = (overrides: Row = {}): Row => ({
  id: 'w-1',
  restaurantId: 'r-1',
  customerName: 'Ravi',
  partySize: 3,
  status: 'waiting',
  position: 1,
  tableId: null,
  ...overrides,
});
const tableRow = (overrides: Row = {}): Row => ({
  id: 't-3',
  restaurantId: 'r-1',
  status: 'available',
  currentSession: null,
  ...overrides,
});

const setup = (seed: Parameters<typeof makeDb>[0] = {}) => {
  const { db, prisma } = makeDb(seed);
  const gateway = { emitQueueUpdate: jest.fn() };
  const events = { emit: jest.fn() };
  const service = new WaitlistService(prisma, gateway as any, events as any);
  return { service, db, prisma, gateway, events };
};

describe('WAITLIST_TRANSITIONS (TBL-FR-35)', () => {
  it('covers every status', () => {
    expect(Object.keys(WAITLIST_TRANSITIONS).sort()).toEqual(
      [...WAITLIST_STATUSES].sort(),
    );
  });
  it('offers the PRD actions', () => {
    expect(waitlistActions('waiting')).toEqual([
      'notify',
      'seat',
      'cancel',
      'no_show',
    ]);
    expect(waitlistActions('notified')).toEqual(['seat', 'cancel', 'no_show']);
    for (const s of ['seated', 'cancelled', 'no_show']) {
      expect(waitlistActions(s)).toEqual([]);
    }
  });
});

describe('WaitlistService — status moves', () => {
  const actions = {
    notified: (s: WaitlistService) => s.notifyCustomer('r-1', 'w-1'),
    seated: (s: WaitlistService) => s.seatCustomer('r-1', 'w-1'),
    cancelled: (s: WaitlistService) => s.cancelEntry('r-1', 'w-1'),
    no_show: (s: WaitlistService) => s.markNoShow('r-1', 'w-1'),
  } as const;
  const pairs = WAITLIST_STATUSES.flatMap((from) =>
    (Object.keys(actions) as (keyof typeof actions)[]).map(
      (to) => [from, to] as const,
    ),
  );

  it.each(pairs)('%s → %s follows the table', async (from, to) => {
    const { service, db, gateway } = setup({
      entries: [entry({ status: from })],
    });
    const call = actions[to](service);
    if (canMoveWaitlistEntry(from, to)) {
      await expect(call).resolves.toMatchObject({ status: to });
      expect(db.entries[0].status).toBe(to);
      expect(gateway.emitQueueUpdate).toHaveBeenCalledWith(
        'r-1',
        expect.any(Array),
      );
    } else {
      await expect(call).rejects.toMatchObject({
        response: { code: 'WAITLIST_INVALID_TRANSITION' },
      });
      expect(db.entries[0].status).toBe(from);
    }
  });

  it('notify sends no SMS and stamps notifiedAt (SMS deferred)', async () => {
    const { service, db } = setup({
      entries: [entry({ customerPhone: '+91' })],
    });
    await service.notifyCustomer('r-1', 'w-1');
    expect(db.entries[0].notifiedAt).toBeInstanceOf(Date);
    // The service has no SMS dependency at all.
    expect((service as any).notificationService).toBeUndefined();
  });

  it('a concurrent action loses with 409 WAITLIST_STATUS_CONFLICT', async () => {
    const { service, db, prisma } = setup({ entries: [entry()] });
    prisma.waitlistEntry.updateMany.mockImplementationOnce(async () => {
      db.entries[0].status = 'cancelled';
      return { count: 0 };
    });
    await expect(service.markNoShow('r-1', 'w-1')).rejects.toMatchObject({
      response: { code: 'WAITLIST_STATUS_CONFLICT' },
    });
  });

  it('closes the queue gap after a party leaves', async () => {
    const { service, db } = setup({
      entries: [
        entry({ id: 'w-1', position: 1 }),
        entry({ id: 'w-2', position: 2 }),
        entry({ id: 'w-3', position: 3 }),
      ],
    });
    await service.cancelEntry('r-1', 'w-1');
    expect(db.entries.find((e) => e.id === 'w-2')!.position).toBe(1);
    expect(db.entries.find((e) => e.id === 'w-3')!.position).toBe(2);
  });

  it("another business's entry is not found", async () => {
    const { service } = setup({ entries: [entry({ restaurantId: 'r-2' })] });
    await expect(service.notifyCustomer('r-1', 'w-1')).rejects.toThrow(
      'Waitlist entry not found',
    );
  });
});

describe('WaitlistService — seat at a table (BE-TBL-06, Q58)', () => {
  it('occupies the table with an order-less session naming the entry', async () => {
    const { service, db, events } = setup({
      entries: [entry({ status: 'notified' })],
      tables: [tableRow()],
    });
    const result = await service.seatCustomer('r-1', 'w-1', {
      tableId: 't-3',
      staffId: 'u-1',
      staffName: 'Asha',
    });
    expect(result).toMatchObject({ status: 'seated', tableId: 't-3' });
    expect(db.tables[0].status).toBe('occupied');
    expect(db.tables[0].currentSession).toMatchObject({
      source: 'waitlist',
      waitlistEntryId: 'w-1',
      customerCount: 3,
      staffName: 'Asha',
    });
    expect(db.tables[0].currentSession.orderId).toBeUndefined();
    expect(events.emit).toHaveBeenCalledWith(
      'table.updated',
      expect.objectContaining({ tableId: 't-3', status: 'occupied' }),
    );
  });

  it('a reserved or occupied table is 409 and the entry stays in the queue', async () => {
    for (const status of ['reserved', 'occupied', 'maintenance']) {
      const { service, db } = setup({
        entries: [entry()],
        tables: [tableRow({ status })],
      });
      await expect(
        service.seatCustomer('r-1', 'w-1', { tableId: 't-3' }),
      ).rejects.toMatchObject({
        response: { code: 'TABLE_NOT_AVAILABLE', details: { status } },
      });
      expect(db.entries[0]).toMatchObject({ status: 'waiting', tableId: null });
    }
  });

  it("another business's table is not found and nothing is written", async () => {
    const { service, db } = setup({
      entries: [entry()],
      tables: [tableRow({ restaurantId: 'r-2' })],
    });
    await expect(
      service.seatCustomer('r-1', 'w-1', { tableId: 't-3' }),
    ).rejects.toThrow('Table not found');
    expect(db.entries[0].status).toBe('waiting');
    expect(db.tables[0].status).toBe('available');
  });

  it('needs the tables feature to seat at a table', async () => {
    const { service, db } = setup({
      entries: [entry()],
      tables: [tableRow()],
      features: ['reservations'],
    });
    await expect(
      service.seatCustomer('r-1', 'w-1', { tableId: 't-3' }),
    ).rejects.toThrow('Tables feature');
    expect(db.entries[0].status).toBe('waiting');
  });

  it('without a table it only marks the entry seated', async () => {
    const { service, db, prisma } = setup({ entries: [entry()] });
    await service.seatCustomer('r-1', 'w-1');
    expect(db.entries[0].status).toBe('seated');
    expect(prisma.table.updateMany).not.toHaveBeenCalled();
  });
});
