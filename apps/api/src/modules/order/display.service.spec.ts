import {
  DisplayService,
  DISPLAY_RECENT_MINUTES,
  DISPLAY_UNKNOWN_SLUG_CACHE_MS,
} from './display.service';

/**
 * The order board feed (public-display-tracking-brief §8, BE-PUB-01..05 and
 * BE-ORD-07): who gets it, what's on it, and how often it hits the database.
 */

type Row = Record<string, unknown>;
type Where = {
  status: string | { in: string[] };
  orderType?: { not: string };
  actualCompletionTime?: { gte: Date };
};
const NOW = new Date('2026-10-11T14:00:00.000Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);

const order = (over: Row = {}): Row => ({
  id: 'o-1',
  orderNumber: 'ORD-AB12-9F21',
  dailyNumber: null,
  status: 'preparing',
  orderType: 'takeaway',
  createdAt: ago(20),
  updatedAt: ago(1),
  timestamps: {},
  actualCompletionTime: null,
  // Columns a careless select would leak; the stub only returns selected keys.
  customerInfo: { name: 'Priya', phone: '+919876543210' },
  trackingToken: 'secret-token',
  restaurantId: 'r-1',
  ...over,
});

const business = (over: Row = {}): Row => ({
  id: 'r-1',
  name: 'Chai Point',
  logo: 'https://cdn.example/logo.png',
  status: 'active',
  timezone: 'UTC',
  settings: {
    palette: 'graphite',
    display: { publicBoard: true, readyWindowMinutes: 5 },
  },
  ...over,
});

/** A shared-cache double that can grant a membership. */
const makeCache = (members: string[] = []) => {
  const store = new Map<string, unknown>();
  return {
    store,
    get: jest.fn((key: string) => {
      if (key.startsWith('biz-access:')) {
        const userId = key.split(':')[2];
        return Promise.resolve(
          members.includes(userId) ? { role: 'staff' } : undefined,
        );
      }
      return Promise.resolve(store.get(key));
    }),
    set: jest.fn((key: string, value: unknown) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    del: jest.fn((key: string) => {
      store.delete(key);
      return Promise.resolve();
    }),
  };
};

const setup = (
  opts: {
    biz?: Row | null;
    orders?: Row[];
    members?: string[];
  } = {},
) => {
  const rows = opts.orders ?? [];
  const pick = (r: Row, select: Record<string, boolean>) =>
    Object.fromEntries(Object.keys(select).map((k) => [k, r[k]]));
  const matches = (r: Row, where: Where) =>
    typeof where.status === 'string'
      ? r.status === where.status &&
        (r.actualCompletionTime as Date) >=
          (where.actualCompletionTime?.gte ?? NOW)
      : where.status.in.includes(r.status as string) &&
        (!where.orderType || r.orderType !== where.orderType.not);
  const findMany = jest.fn(
    ({ where, select }: { where: Where; select: Record<string, boolean> }) =>
      Promise.resolve(
        rows.filter((r) => matches(r, where)).map((r) => pick(r, select)),
      ),
  );
  const findUnique = jest.fn(() =>
    Promise.resolve(opts.biz === undefined ? business() : opts.biz),
  );
  // A cache miss on the membership falls through to the database: nobody
  // there is a member either.
  const prisma = {
    restaurant: { findUnique },
    order: { findMany },
    user: { findUnique: jest.fn(() => Promise.resolve({ banned: false })) },
    businessUser: { findFirst: jest.fn(() => Promise.resolve(null)) },
    franchiseUser: { findFirst: jest.fn(() => Promise.resolve(null)) },
  };
  const cache = makeCache(opts.members ?? []);
  const service = new DisplayService(prisma as never, cache as never);
  return { service, findMany, findUnique, cache };
};

describe('DisplayService — visibility (BE-PUB-01)', () => {
  const off = business({ settings: { display: { publicBoard: false } } });

  it('404s an anonymous caller when the board is off, like an unknown slug', async () => {
    const { service } = setup({ biz: off });
    await expect(
      service.getDisplayQueue('chai', null, NOW),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
    const unknown = setup({ biz: null }).service;
    await expect(
      unknown.getDisplayQueue('nope', null, NOW),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
  });

  it('404s a signed-in non-member when the board is off', async () => {
    const { service } = setup({ biz: off, members: ['u-staff'] });
    await expect(
      service.getDisplayQueue('chai', 'u-stranger', NOW),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('serves a member with the board off (the staff hall board)', async () => {
    const { service } = setup({
      biz: off,
      members: ['u-staff'],
      orders: [order()],
    });
    const q = await service.getDisplayQueue('chai', 'u-staff', NOW);
    expect(q.orders).toHaveLength(1);
  });

  it('serves an anonymous caller when the board is on', async () => {
    const { service } = setup({ orders: [order()] });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q.orders.map((o) => o.id)).toEqual(['o-1']);
  });

  it('answers an off board 404 before revealing a suspension (no existence oracle)', async () => {
    const { service } = setup({
      biz: business({ status: 'suspended', settings: {} }),
    });
    await expect(
      service.getDisplayQueue('chai', null, NOW),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
  });

  it('403s a suspended business and 404s a deleted one, for everyone', async () => {
    const suspended = setup({
      biz: business({ status: 'suspended' }),
      members: ['u-staff'],
    }).service;
    await expect(
      suspended.getDisplayQueue('chai', 'u-staff', NOW),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'BUSINESS_SUSPENDED' },
    });
    const deleted = setup({ biz: business({ status: 'deleted' }) }).service;
    await expect(
      deleted.getDisplayQueue('chai', null, NOW),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('DisplayService — response shape (BE-PUB-02, brief §7.1)', () => {
  it('returns exactly the board fields: no business id, no customer field', async () => {
    const { service } = setup({
      orders: [
        order({ dailyNumber: 41 }),
        order({
          id: 'o-2',
          status: 'ready',
          timestamps: { readyAt: ago(1).toISOString() },
        }),
      ],
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(Object.keys(q).sort()).toEqual(
      [
        'businessLogo',
        'businessName',
        'orders',
        'palette',
        'readyWindowMinutes',
        'serverTime',
        'timezone',
      ].sort(),
    );
    for (const o of q.orders) {
      expect(Object.keys(o).sort()).toEqual(
        [
          'callNumber',
          'completedAt',
          'createdAt',
          'dailyNumber',
          'id',
          'orderNumber',
          'orderType',
          'readyAt',
          'status',
          'updatedAt',
        ].sort(),
      );
    }
    const json = JSON.stringify(q);
    expect(json).not.toMatch(/Priya|9876543210|secret-token|r-1/);
    expect(q).toMatchObject({
      businessName: 'Chai Point',
      timezone: 'Asia/Kolkata', // stored UTC = never set (D19)
      palette: 'graphite',
      readyWindowMinutes: 5,
      serverTime: NOW.toISOString(),
    });
    expect(q.orders[0]).toMatchObject({ callNumber: '41', readyAt: null });
    expect(q.orders[1]).toMatchObject({
      callNumber: '9F21',
      readyAt: ago(1).toISOString(),
    });
  });

  it('never selects a customer or token column', async () => {
    const { service, findMany } = setup({ members: ['u'] });
    await service.getDisplayQueue('chai', 'u', NOW);
    for (const [arg] of findMany.mock.calls) {
      const keys = Object.keys((arg as { select: object }).select);
      expect(
        keys.some((k) => /customer|phone|token|address|name/i.test(k)),
      ).toBe(false);
    }
  });

  it('keeps a real stored zone and defaults the window and palette', async () => {
    const { service } = setup({
      biz: business({
        timezone: 'Asia/Dubai',
        settings: { display: { publicBoard: true, readyWindowMinutes: 99 } },
      }),
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q).toMatchObject({
      timezone: 'Asia/Dubai',
      readyWindowMinutes: 5,
      palette: 'ledger',
    });
  });
});

describe('DisplayService — ready window (BE-PUB-03)', () => {
  const twoMinutes = business({
    settings: { display: { publicBoard: true, readyWindowMinutes: 2 } },
  });

  it('drops a ready order from the public feed once its window has passed', async () => {
    const { service } = setup({
      biz: twoMinutes,
      orders: [
        order({
          id: 'old',
          status: 'ready',
          timestamps: { readyAt: ago(3).toISOString() },
        }),
        order({
          id: 'fresh',
          status: 'serving',
          timestamps: { readyAt: ago(1).toISOString() },
        }),
        order({ id: 'cooking', status: 'preparing', updatedAt: ago(40) }),
      ],
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q.orders.map((o) => o.id).sort()).toEqual(['cooking', 'fresh']);
  });

  it('dates a ready order by updatedAt when timestamps.readyAt is missing', async () => {
    const { service } = setup({
      biz: twoMinutes,
      orders: [
        order({ id: 'a', status: 'ready', updatedAt: ago(3) }),
        order({ id: 'b', status: 'ready', updatedAt: ago(1) }),
      ],
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q.orders.map((o) => o.id)).toEqual(['b']);
  });

  it('ready → preparing → ready starts the window over (readyAt resets)', async () => {
    // First ready 10 min ago, sent back, ready again 1 min ago: order.service
    // rewrites timestamps.readyAt on every move into ready.
    const { service } = setup({
      biz: twoMinutes,
      orders: [
        order({
          status: 'ready',
          timestamps: {
            readyAt: ago(1).toISOString(),
            preparingAt: ago(5).toISOString(),
          },
        }),
      ],
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q.orders).toHaveLength(1);
  });

  it('members keep every ready order, however old (the staff board)', async () => {
    const { service } = setup({
      biz: twoMinutes,
      members: ['u'],
      orders: [
        order({
          status: 'ready',
          timestamps: { readyAt: ago(30).toISOString() },
        }),
      ],
    });
    const q = await service.getDisplayQueue('chai', 'u', NOW);
    expect(q.orders).toHaveLength(1);
  });

  it('the public feed has no Picked up rows (D5) and no delivery orders (D6)', async () => {
    const { service, findMany } = setup({
      orders: [
        order({ id: 'del', orderType: 'delivery' }),
        order({
          id: 'done',
          status: 'completed',
          actualCompletionTime: ago(2),
        }),
        order({ id: 'take' }),
      ],
    });
    const q = await service.getDisplayQueue('chai', null, NOW);
    expect(q.orders.map((o) => o.id)).toEqual(['take']);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it(`members get Picked up = completed in the last ${DISPLAY_RECENT_MINUTES} min, never pending_approval (BE-ORD-07)`, async () => {
    const { service, findMany } = setup({
      members: ['u'],
      orders: [
        order({ id: 'a', status: 'preparing', dailyNumber: 4 }),
        order({ id: 'p', status: 'pending_approval' }),
        order({ id: 'c', status: 'completed', actualCompletionTime: ago(5) }),
        order({
          id: 'gone',
          status: 'completed',
          actualCompletionTime: ago(31),
        }),
        order({ id: 'del', orderType: 'delivery' }),
      ],
    });
    const q = await service.getDisplayQueue('chai', 'u', NOW);
    expect(q.orders.map((o) => [o.id, o.status])).toEqual([
      ['a', 'preparing'],
      ['del', 'preparing'],
      ['c', 'completed'],
    ]);
    expect(q.orders[2].completedAt).toBe(ago(5).toISOString());
    const [open, done] = findMany.mock.calls.map(
      ([arg]) => arg.where as Where & Row,
    );
    expect(open).toMatchObject({ restaurantId: 'r-1', deletedAt: null });
    expect((open.status as { in: string[] }).in).not.toContain(
      'pending_approval',
    );
    expect(done.actualCompletionTime?.gte).toEqual(ago(DISPLAY_RECENT_MINUTES));
  });
});

describe('DisplayService — load (BE-PUB-04, -05)', () => {
  it('caches the slug lookup', async () => {
    const { service, findUnique } = setup();
    await service.resolveBoard('chai');
    await service.resolveBoard('chai');
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('remembers an unknown slug briefly, so rotating made-up slugs costs one lookup each', async () => {
    const { service, findUnique, cache } = setup({ biz: null });
    expect(await service.resolveBoard('nope')).toBeNull();
    expect(await service.resolveBoard('nope')).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      expect.stringContaining('nope'),
      { missing: true },
      DISPLAY_UNKNOWN_SLUG_CACHE_MS,
    );
    expect(DISPLAY_UNKNOWN_SLUG_CACHE_MS).toBeLessThanOrEqual(10_000);
    await expect(
      service.getDisplayQueue('nope', null, NOW),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('serves many boards inside a second from one query', async () => {
    const { service, findMany } = setup({ orders: [order()] });
    await Promise.all(
      Array.from({ length: 10 }, () =>
        service.getDisplayQueue('chai', null, NOW),
      ),
    );
    await service.getDisplayQueue('chai', null, new Date(NOW.getTime() + 900));
    expect(findMany).toHaveBeenCalledTimes(1);
    await service.getDisplayQueue('chai', null, new Date(NOW.getTime() + 1000));
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('a display ping busts the memo, here and in other processes', async () => {
    const { service, findMany, cache } = setup({ orders: [order()] });
    await service.getDisplayQueue('chai', null, NOW);
    await service.changed('r-1');
    await service.getDisplayQueue('chai', null, NOW);
    expect(findMany).toHaveBeenCalledTimes(2);

    // Another process moved the shared version marker: this memo is stale.
    cache.store.set('display-ver:r-1', 'other-process');
    await service.getDisplayQueue('chai', null, NOW);
    expect(findMany).toHaveBeenCalledTimes(3);
  });

  it('keeps public and member feeds apart in the memo', async () => {
    const { service } = setup({
      members: ['u'],
      orders: [
        order({
          id: 'done',
          status: 'completed',
          actualCompletionTime: ago(2),
        }),
      ],
    });
    const member = await service.getDisplayQueue('chai', 'u', NOW);
    const anon = await service.getDisplayQueue('chai', null, NOW);
    expect(member.orders).toHaveLength(1);
    expect(anon.orders).toHaveLength(0);
  });

  it('does not keep a failed read', async () => {
    const { service, findMany } = setup({ orders: [order()] });
    findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(service.getDisplayQueue('chai', null, NOW)).rejects.toThrow(
      'db down',
    );
    await expect(
      service.getDisplayQueue('chai', null, NOW),
    ).resolves.toBeDefined();
  });
});
