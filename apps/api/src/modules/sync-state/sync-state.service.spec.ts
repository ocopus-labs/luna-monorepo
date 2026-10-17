import { NotFoundException } from '@nestjs/common';
import { SyncStateService, settingsVersionsOf } from './sync-state.service';

/**
 * BE-READ-01: every read is scoped by the authorised business id and the
 * response carries version numbers only.
 */
const makeService = (
  opts: {
    business?: unknown;
    menu?: unknown;
    minVersion?: string;
  } = {},
) => {
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue(
        opts.business === undefined
          ? {
              settings: {
                versions: { paymentMethods: 4, tax: 2, junk: 'x', zero: 0 },
                paymentCredentials: { secret: 'never' },
                name: 'Cafe',
              },
            }
          : opts.business,
      ),
    },
    menuItem: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.menu === undefined
            ? { revision: 1842, menuVersion: '3.4' }
            : opts.menu,
        ),
    },
    floorArea: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'a1', layoutVersion: 17 },
        { id: 'a2', layoutVersion: 9 },
      ]),
    },
    kitchenStation: {
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 3 },
        _max: { updatedAt: new Date(1_700_000_000_000) },
      }),
    },
    // OFF-02a: the feed head (snapshot xmin) and the retention watermark.
    $queryRaw: jest.fn((strings: string[]) =>
      Promise.resolve(
        strings.join('?').includes('change_log_watermark')
          ? [{ xid: '900', row_id: 77n }]
          : [{ xmin: '4242' }],
      ),
    ),
  };
  const capabilities = {
    forMember: jest.fn().mockResolvedValue({ version: 'rules:ctx' }),
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'CLIENT_MIN_VERSION' ? opts.minVersion : undefined,
    ),
  };
  const service = new SyncStateService(
    prisma as never,
    capabilities as never,
    config as never,
  );
  return { service, prisma, capabilities };
};

const member = { role: 'staff', permissions: [] };
const now = new Date('2026-10-12T10:42:07.120Z');

describe('SyncStateService', () => {
  it('returns per-family versions', async () => {
    const { service } = makeService({ minVersion: ' 2026.10.1 ' });
    await expect(service.forMember('biz-1', member, now)).resolves.toEqual({
      serverTime: '2026-10-12T10:42:07.120Z',
      menu: { revision: 1842, publishedVersion: 3.4 },
      settings: { paymentMethods: 4, tax: 2 },
      floor: { areas: { a1: 17, a2: 9 } },
      stations: { version: '3-1700000000000' },
      capabilities: { hash: 'rules:ctx' },
      client: { minVersion: '2026.10.1' },
      changes: {
        cursor: '00000000000000004242.0000000000000000000',
        minCursor: '00000000000000000900.0000000000000000077',
      },
    });
  });

  it('reads the feed cursors before any version, so a racing edit is replayed, never skipped', async () => {
    const { service, prisma } = makeService();
    const order: string[] = [];
    let cursorsDone = 0;
    prisma.$queryRaw.mockImplementation((strings: string[]) => {
      order.push('cursor');
      return new Promise((r) =>
        setImmediate(() => {
          cursorsDone++;
          r(
            strings.join('?').includes('change_log_watermark')
              ? [{ xid: '900', row_id: 77n }]
              : [{ xmin: '4242' }],
          );
        }),
      );
    });
    const versionRead = (name: string, value: unknown) =>
      jest.fn(() => {
        order.push(`${name}:${cursorsDone}`);
        return Promise.resolve(value);
      });
    prisma.menuItem.findFirst = versionRead('menu', {
      revision: 1,
      menuVersion: '1',
    });
    prisma.floorArea.findMany = versionRead('floor', []);

    await service.forMember('biz-1', member, now);

    expect(order.slice(0, 2)).toEqual(['cursor', 'cursor']);
    // Both cursor reads had finished before the version reads started.
    expect(order).toContain('menu:2');
    expect(order).toContain('floor:2');
  });

  it('scopes every read by the business id and selects versions only', async () => {
    const { service, prisma, capabilities } = makeService();
    await service.forMember('biz-1', member, now);
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { settings: true },
    });
    expect(prisma.menuItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'biz-1' },
        select: { revision: true, menuVersion: true },
      }),
    );
    expect(prisma.floorArea.findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'biz-1' },
      select: { id: true, layoutVersion: true },
    });
    expect(prisma.kitchenStation.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'biz-1' } }),
    );
    expect(capabilities.forMember).toHaveBeenCalledWith('biz-1', member, now);
  });

  it('never leaks settings content, only section numbers', async () => {
    const { service } = makeService();
    const res = await service.forMember('biz-1', member, now);
    const json = JSON.stringify(res);
    expect(json).not.toContain('never');
    expect(json).not.toContain('Cafe');
    expect(json).not.toContain('paymentCredentials');
  });

  it('a business with no menu, floor or stations yet', async () => {
    const { service, prisma } = makeService({ menu: null });
    prisma.floorArea.findMany.mockResolvedValue([]);
    prisma.kitchenStation.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _max: { updatedAt: null },
    });
    await expect(
      service.forMember('biz-1', member, now),
    ).resolves.toMatchObject({
      menu: { revision: 0, publishedVersion: 1 },
      floor: { areas: {} },
      stations: { version: '0-0' },
      client: { minVersion: null },
    });
  });

  it('404s an unknown business', async () => {
    const { service } = makeService({ business: null });
    await expect(service.forMember('biz-x', member, now)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('settingsVersionsOf ignores everything but positive numbers', () => {
    expect(settingsVersionsOf(null)).toEqual({});
    expect(settingsVersionsOf({ versions: 'x' })).toEqual({});
    expect(
      settingsVersionsOf({ versions: { a: 1, b: -1, c: Number.NaN, d: '2' } }),
    ).toEqual({ a: 1 });
  });
});
