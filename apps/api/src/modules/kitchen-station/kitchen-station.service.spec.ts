jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
// Pricing v4: the kitchen screen limit (its rules: kds-screen-limit.spec).
jest.mock('src/lib/billing', () => ({
  lockBusinessKitchenScreens: jest.fn(),
  assertKdsScreenLimit: jest.fn(),
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  assertKdsScreenLimit,
  lockBusinessKitchenScreens,
} from 'src/lib/billing';
import { KitchenStationService } from './kitchen-station.service';

interface Station {
  id: string;
  businessId: string;
  isActive: boolean;
  categoryIds: string[];
}

interface StationWhere {
  businessId: string;
  id?: string;
  isActive?: boolean;
  categoryIds?: { has?: string };
}

function setup(stations: Station[]) {
  const rows = stations.map((s) => ({ ...s, categoryIds: [...s.categoryIds] }));
  const pick = (where: StationWhere) =>
    rows.filter(
      (s) =>
        s.businessId === where.businessId &&
        (where.id === undefined || s.id === where.id) &&
        (where.isActive === undefined || s.isActive === where.isActive) &&
        (where.categoryIds?.has === undefined ||
          s.categoryIds.includes(where.categoryIds.has)),
    );
  const kitchenStation = {
    findFirst: jest.fn(({ where }: { where: StationWhere }) =>
      Promise.resolve(pick(where)[0] ?? null),
    ),
    findMany: jest.fn(({ where }: { where: StationWhere }) =>
      Promise.resolve(pick(where)),
    ),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: StationWhere;
        data: { categoryIds: string[] };
      }) => {
        const hit = pick(where);
        for (const s of hit) s.categoryIds = [...data.categoryIds];
        return Promise.resolve({ count: hit.length });
      },
    ),
    create: jest.fn(({ data }: { data: Station & { name: string } }) =>
      Promise.resolve({ id: 's-new', ...data }),
    ),
    update: jest.fn(
      ({ where, data }: { where: { id: string }; data: object }) =>
        Promise.resolve({ id: where.id, name: 'x', ...data }),
    ),
  };
  const $queryRaw = jest.fn().mockResolvedValue([]);
  const prisma = {
    kitchenStation,
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({ kitchenStation, $queryRaw }),
  };
  const audit = { create: jest.fn() };
  const menu = {
    getMenu: jest.fn().mockResolvedValue({
      categories: [{ id: 'c-tea' }, { id: 'c-mains' }],
    }),
    // CAT-4: the station reads only the categories; served from `getMenu`.
    getCategories(
      this: { getMenu: (b: string) => Promise<unknown> },
      b: string,
    ): Promise<unknown> {
      return this.getMenu(b).then(
        (m) => (m as { categories: unknown[] }).categories,
      );
    },
  };
  const service = new KitchenStationService(
    prisma as never,
    audit as never,
    menu as never,
  );
  return { service, rows, kitchenStation, audit, $queryRaw };
}

const kitchen = (): Station => ({
  id: 's-kitchen',
  businessId: 'r-1',
  isActive: true,
  categoryIds: ['c-mains', 'c-tea'],
});
const tea = (): Station => ({
  id: 's-tea',
  businessId: 'r-1',
  isActive: true,
  categoryIds: [],
});
const foreign = (): Station => ({
  id: 's-foreign',
  businessId: 'r-2',
  isActive: true,
  categoryIds: ['c-tea'],
});

describe('KitchenStationService.routeCategory', () => {
  it('moves a category to a station and off the one that had it', async () => {
    const t = setup([kitchen(), tea(), foreign()]);
    const res = await t.service.routeCategory('r-1', 'c-tea', 's-tea', 'u-1');
    expect(res).toMatchObject({ categoryId: 'c-tea', stationId: 's-tea' });
    const by = (id: string) => t.rows.find((s) => s.id === id)?.categoryIds;
    expect(by('s-tea')).toEqual(['c-tea']);
    expect(by('s-kitchen')).toEqual(['c-mains']);
    // Another business's station is never touched.
    expect(by('s-foreign')).toEqual(['c-tea']);
    for (const call of t.kitchenStation.updateMany.mock.calls) {
      expect(call[0].where.businessId).toBe('r-1');
    }
    expect(t.audit.create).toHaveBeenCalled();
    // The business's station rows were locked for the read-modify-write.
    expect(t.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('null takes the category off every station', async () => {
    const t = setup([kitchen(), tea()]);
    await t.service.routeCategory('r-1', 'c-tea', null, 'u-1');
    expect(t.rows.every((s) => !s.categoryIds.includes('c-tea'))).toBe(true);
  });

  it('routing to the station that already has it changes nothing', async () => {
    const t = setup([kitchen(), tea()]);
    await t.service.routeCategory('r-1', 'c-tea', 's-kitchen', 'u-1');
    expect(t.rows[0]?.categoryIds).toEqual(['c-mains', 'c-tea']);
    expect(t.kitchenStation.updateMany).not.toHaveBeenCalled();
  });

  it("404s for another business's station or an unknown category", async () => {
    const t = setup([kitchen(), foreign()]);
    await expect(
      t.service.routeCategory('r-1', 'c-tea', 's-foreign', 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      t.service.routeCategory('r-1', 'c-nope', 's-kitchen', 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(t.kitchenStation.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an inactive station', async () => {
    const t = setup([kitchen(), { ...tea(), isActive: false }]);
    await expect(
      t.service.routeCategory('r-1', 'c-tea', 's-tea', 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('KitchenStationService.getUnassignedCategories', () => {
  it('leaves out ready-to-serve categories: they need no station', async () => {
    const t = setup([kitchen()]);
    const menu = (
      t.service as unknown as { menuService: { getMenu: jest.Mock } }
    ).menuService;
    menu.getMenu.mockResolvedValue({
      categories: [
        { id: 'c-mains', name: 'Mains' },
        { id: 'c-tea', name: 'Tea' },
        { id: 'c-dessert', name: 'Desserts', requiresKitchen: true },
        { id: 'c-packaged', name: 'Packaged', requiresKitchen: false },
      ],
    });
    const { categories } = await t.service.getUnassignedCategories('r-1');
    expect(categories).toEqual([{ id: 'c-dessert', name: 'Desserts' }]);
  });
});

describe('KitchenStationService: the kitchen screen limit (pricing v4)', () => {
  const lock = lockBusinessKitchenScreens as jest.Mock;
  const limit = assertKdsScreenLimit as jest.Mock;
  beforeEach(() => {
    lock.mockReset();
    limit.mockReset();
  });

  it('creating a station locks the business, checks the limit, then inserts', async () => {
    const t = setup([]);
    await t.service.create('r-1', 'u-1', { name: 'Grill', categoryIds: [] });
    expect(lock).toHaveBeenCalledWith(expect.anything(), 'r-1');
    expect(limit).toHaveBeenCalledWith(expect.anything(), 'r-1');
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      limit.mock.invocationCallOrder[0]!,
    );
    expect(t.kitchenStation.create).toHaveBeenCalled();
  });

  it('a refusal inserts nothing', async () => {
    limit.mockRejectedValue(
      new ConflictException({ code: 'KDS_SCREEN_LIMIT' }),
    );
    const t = setup([]);
    await expect(
      t.service.create('r-1', 'u-1', { name: 'Grill', categoryIds: [] }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.kitchenStation.create).not.toHaveBeenCalled();
  });

  it('switching an inactive station back on is checked; renaming an active one is not', async () => {
    const t = setup([{ ...tea(), isActive: false }, kitchen()]);
    await t.service.update('r-1', 's-tea', 'u-1', { isActive: true });
    expect(limit).toHaveBeenCalledTimes(1);
    await t.service.update('r-1', 's-kitchen', 'u-1', { name: 'Hot line' });
    await t.service.update('r-1', 's-kitchen', 'u-1', { isActive: true });
    expect(limit).toHaveBeenCalledTimes(1);
  });
});
