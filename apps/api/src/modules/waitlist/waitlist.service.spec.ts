jest.mock('better-auth/node', () => ({
  fromNodeHeaders: (h: unknown) => h,
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import type { HttpException } from '@nestjs/common';
import {
  WAITLIST_STATUSES,
  WAITLIST_TRANSITIONS,
  canMoveWaitlistEntry,
  waitlistActions,
} from '@ocopus/domain';
import { WaitlistService, waitlistSpotEndedAt } from './waitlist.service';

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

describe('WaitlistService — public tracker (BE-PUB-09)', () => {
  const NOW = new Date('2026-10-11T15:00:00.000Z');
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

  // What the database would hand back if the select asked for everything:
  // the guest's name, phone and the staff notes are present, so the test
  // proves the service never asks for them and never returns them.
  const fullRow = (overrides: Row = {}): Row => ({
    id: 'w-9',
    restaurantId: 'r-1',
    customerName: 'Ravi Kumar',
    customerPhone: '+919800000000',
    notes: 'VIP, allergic to nuts',
    trackingToken: 'tok',
    tableId: null,
    partySize: 4,
    status: 'waiting',
    position: 3,
    estimatedWaitMinutes: 15,
    joinedAt: hoursAgo(1),
    notifiedAt: null,
    seatedAt: null,
    createdAt: hoursAgo(1),
    updatedAt: hoursAgo(1),
    restaurant: {
      id: 'r-1',
      name: 'Chai Point',
      slug: 'chai-point',
      logo: 'https://cdn.example/logo.png',
      settings: { palette: 'graphite', notes: 'internal' },
      timezone: 'UTC',
      status: 'active',
      ownerId: 'u-1',
      enabledFeatures: ['pos', 'reservations'],
    },
    ...overrides,
  });

  /** A prisma stub that honours `select` like Prisma does. */
  type Select = { [key: string]: boolean | { select: Select } };
  const pick = (row: Row, select: Select): Row =>
    Object.fromEntries(
      Object.entries(select)
        .filter(([, v]) => v)
        .map(([k, v]) => [
          k,
          typeof v === 'object' && row[k]
            ? pick(row[k] as Row, v.select)
            : (row[k] as unknown),
        ]),
    );

  const trackerSetup = (row: Row | null) => {
    const findUnique = jest.fn(({ select }: { select: Select }) =>
      Promise.resolve(row ? pick(row, select) : null),
    );
    const prisma: any = { waitlistEntry: { findUnique } };
    const service = new WaitlistService(prisma, {
      emitQueueUpdate: jest.fn(),
    } as any);
    return { service, findUnique };
  };

  it('returns exactly the spot and the public business fields', async () => {
    const { service, findUnique } = trackerSetup(fullRow());
    const res = await service.trackPosition('tok', NOW);

    expect(Object.keys(res).sort()).toEqual(['business', 'entry']);
    expect(Object.keys(res.entry).sort()).toEqual(
      [
        'estimatedWaitMinutes',
        'joinedAt',
        'notifiedAt',
        'partySize',
        'position',
        'seatedAt',
        'status',
      ].sort(),
    );
    expect(Object.keys(res.business).sort()).toEqual(
      ['logo', 'name', 'palette', 'slug', 'timezone'].sort(),
    );
    expect(res.entry).toMatchObject({
      status: 'waiting',
      position: 3,
      partySize: 4,
      estimatedWaitMinutes: 15,
    });
    expect(res.business).toEqual({
      name: 'Chai Point',
      slug: 'chai-point',
      logo: 'https://cdn.example/logo.png',
      palette: 'graphite',
      timezone: 'Asia/Kolkata', // stored UTC = never set (D19)
    });

    // PII never leaves: not in the payload, not even selected.
    const json = JSON.stringify(res);
    expect(json).not.toContain('Ravi');
    expect(json).not.toContain('+9198');
    expect(json).not.toContain('allergic');
    const select: Select = findUnique.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('customerName');
    expect(select).not.toHaveProperty('customerPhone');
    expect(select).not.toHaveProperty('notes');
    expect(select).not.toHaveProperty('id');
  });

  it('keeps a real stored timezone and falls back to the default palette', async () => {
    const row = fullRow();
    row.restaurant = {
      ...row.restaurant,
      timezone: 'Asia/Dubai',
      settings: { palette: 'neon' },
    };
    const { service } = trackerSetup(row);
    const res = await service.trackPosition('tok', NOW);
    expect(res.business.timezone).toBe('Asia/Dubai');
    expect(res.business.palette).toBe('ledger');
  });

  it('404s an unknown token with a code', async () => {
    const { service } = trackerSetup(null);
    await expect(service.trackPosition('nope', NOW)).rejects.toMatchObject({
      status: 404,
      response: { code: 'WAITLIST_ENTRY_NOT_FOUND' },
    });
  });

  it('404s like an unknown link when the business turned the waitlist off', async () => {
    for (const enabledFeatures of [['pos', 'tables'], [], undefined]) {
      const row = fullRow();
      (row.restaurant as Row).enabledFeatures = enabledFeatures;
      const err = (await trackerSetup(row)
        .service.trackPosition('tok', NOW)
        .catch((e: unknown) => e)) as HttpException;
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toEqual({
        code: 'WAITLIST_ENTRY_NOT_FOUND',
        message: 'Waitlist entry not found',
      });
      // Nothing about the business either: same body as a mistyped token.
      expect(JSON.stringify(err.getResponse())).not.toContain('Chai');
    }
  });

  it('a suspended business with the waitlist off still answers 404, not its status', async () => {
    const row = fullRow();
    Object.assign(row.restaurant as Row, {
      status: 'suspended',
      enabledFeatures: [],
    });
    await expect(
      trackerSetup(row).service.trackPosition('tok', NOW),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'WAITLIST_ENTRY_NOT_FOUND' },
    });
  });

  it('403s a suspended business and 404s a deleted one', async () => {
    const suspended = fullRow();
    suspended.restaurant = { ...suspended.restaurant, status: 'suspended' };
    await expect(
      trackerSetup(suspended).service.trackPosition('tok', NOW),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'BUSINESS_SUSPENDED' },
    });

    const deleted = fullRow();
    deleted.restaurant = { ...deleted.restaurant, status: 'deleted' };
    await expect(
      trackerSetup(deleted).service.trackPosition('tok', NOW),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
  });

  it('never expires an active spot, however old', async () => {
    for (const status of ['waiting', 'notified']) {
      const { service } = trackerSetup(
        fullRow({ status, joinedAt: hoursAgo(72), updatedAt: hoursAgo(72) }),
      );
      await expect(service.trackPosition('tok', NOW)).resolves.toBeDefined();
    }
  });

  it.each([
    ['seated', { seatedAt: hoursAgo(23), updatedAt: hoursAgo(23) }],
    ['cancelled', { updatedAt: hoursAgo(23) }],
    ['no_show', { updatedAt: hoursAgo(23) }],
  ])('serves a %s spot 23 h after it ended', async (status, times) => {
    const { service } = trackerSetup(fullRow({ status, ...times }));
    const res = await service.trackPosition('tok', NOW);
    expect(res.entry.status).toBe(status);
  });

  it.each([
    ['seated', { seatedAt: hoursAgo(25), updatedAt: hoursAgo(1) }],
    ['cancelled', { updatedAt: hoursAgo(25) }],
    ['no_show', { updatedAt: hoursAgo(25) }],
  ])(
    'answers 410 TRACKING_EXPIRED with the business name only for a %s spot 25 h after it ended',
    async (status, times) => {
      const { service } = trackerSetup(fullRow({ status, ...times }));
      const err = (await service
        .trackPosition('tok', NOW)
        .catch((e: unknown) => e)) as HttpException;
      expect(err.getStatus()).toBe(410);
      expect(err.getResponse()).toEqual({
        code: 'TRACKING_EXPIRED',
        message: expect.any(String),
        details: { business: { name: 'Chai Point' } },
      });
      expect(JSON.stringify(err.getResponse())).not.toContain('Ravi');
    },
  );

  it('dates a seated spot from seatedAt, not a later updatedAt', () => {
    expect(
      waitlistSpotEndedAt({
        status: 'seated',
        seatedAt: hoursAgo(30),
        updatedAt: hoursAgo(1),
      }),
    ).toEqual(hoursAgo(30));
    expect(
      waitlistSpotEndedAt({
        status: 'waiting',
        seatedAt: null,
        updatedAt: hoursAgo(30),
      }),
    ).toBeNull();
  });
});
