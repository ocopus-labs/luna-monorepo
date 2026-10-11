/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- jest asymmetric matchers (expect.objectContaining) are typed any */
// `src/lib/common` re-exports ESM-only better-auth packages; same stubs as
// `table.service.spec.ts`.
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Prisma } from '@prisma/client';
import { FLOOR_UPDATED_EVENT } from 'src/lib/events';
import { FloorPlanService, withFootprint } from './floor-plan.service';
import { SaveFloorLayoutDto } from './dto';

const R = 'r-1';
const AREA = {
  id: 'area-1',
  restaurantId: R,
  name: 'Main floor',
  width: 1200,
  height: 800,
  layoutVersion: 3,
};

function makePrisma() {
  const prisma = {
    floorArea: {
      findFirst: jest.fn().mockResolvedValue(AREA),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ layoutVersion: 8 }),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    floorFixture: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn(),
      createMany: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    table: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  return prisma;
}

function setup() {
  const prisma = makePrisma();
  const tableService = { findAll: jest.fn().mockResolvedValue([]) };
  const audit = { create: jest.fn() };
  const events = { emit: jest.fn() };
  const service = new FloorPlanService(
    prisma as never,
    tableService as never,
    audit as never,
    events as never,
  );
  return { prisma, tableService, audit, events, service };
}

const layoutTable = (over: Record<string, unknown> = {}) => ({
  id: 't-1',
  x: 100,
  y: 100,
  width: 100,
  height: 100,
  rotation: 0,
  shape: 'square' as const,
  ...over,
});

const storedTable = (over: Record<string, unknown> = {}) => ({
  id: 't-1',
  capacity: 4,
  areaId: 'area-1',
  position: { x: 0, y: 0, section: 'Window' },
  seatLayout: null,
  ...over,
});

describe('FloorPlanService.saveLayout', () => {
  it('409s FLOOR_LAYOUT_CONFLICT with the current version on a stale save', async () => {
    const { prisma, service, events } = setup();
    prisma.floorArea.updateMany.mockResolvedValue({ count: 0 });
    prisma.floorArea.findFirst
      .mockResolvedValueOnce(AREA)
      .mockResolvedValueOnce({ ...AREA, layoutVersion: 5 });

    const err = await service
      .saveLayout(
        R,
        'area-1',
        { expectedVersion: 3, tables: [], fixtures: [] },
        'u',
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'FLOOR_LAYOUT_CONFLICT',
      details: { areaId: 'area-1', currentVersion: 5 },
    });
    // The version claim is conditional and tenant-scoped.
    expect(prisma.floorArea.updateMany).toHaveBeenCalledWith({
      where: { id: 'area-1', restaurantId: R, layoutVersion: 3 },
      data: { layoutVersion: { increment: 1 } },
    });
    expect(prisma.table.update).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('404s for an area of another business', async () => {
    const { prisma, service } = setup();
    prisma.floorArea.findFirst.mockResolvedValue(null);
    await expect(
      service.saveLayout(
        R,
        'area-x',
        { expectedVersion: 0, tables: [], fixtures: [] },
        'u',
      ),
    ).rejects.toThrow('Floor area area-x not found');
    expect(prisma.floorArea.findFirst).toHaveBeenCalledWith({
      where: { id: 'area-x', restaurantId: R },
    });
  });

  it('400s when a table id is not this business’s, before writing any table', async () => {
    const { prisma, service } = setup();
    prisma.table.findMany.mockResolvedValue([storedTable()]);

    const err = await service
      .saveLayout(
        R,
        'area-1',
        {
          expectedVersion: 3,
          tables: [layoutTable(), layoutTable({ id: 't-other' })],
          fixtures: [],
        },
        'u',
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'FLOOR_LAYOUT_INVALID',
      details: { ids: ['t-other'] },
    });
    expect(prisma.table.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['t-1', 't-other'] }, restaurantId: R },
      }),
    );
    expect(prisma.table.update).not.toHaveBeenCalled();
  });

  it('400s on a repeated table id without opening a transaction', async () => {
    const { prisma, service } = setup();
    await expect(
      service.saveLayout(
        R,
        'area-1',
        {
          expectedVersion: 3,
          tables: [layoutTable(), layoutTable()],
          fixtures: [],
        },
        'u',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('400s when a table leaves the canvas', async () => {
    const { prisma, service } = setup();
    prisma.table.findMany.mockResolvedValue([storedTable()]);
    await expect(
      service.saveLayout(
        R,
        'area-1',
        {
          expectedVersion: 3,
          tables: [layoutTable({ x: 1150 })],
          fixtures: [],
        },
        'u',
      ),
    ).rejects.toThrow(/canvas width/);
  });

  it('400s when the seat layout does not add up to the capacity', async () => {
    const { prisma, service } = setup();
    prisma.table.findMany.mockResolvedValue([storedTable({ capacity: 6 })]);
    await expect(
      service.saveLayout(
        R,
        'area-1',
        {
          expectedVersion: 3,
          tables: [
            layoutTable({
              shape: 'rectangle',
              seatLayout: { top: 2, right: 0, bottom: 2, left: 0 },
            }),
          ],
          fixtures: [],
        },
        'u',
      ),
    ).rejects.toThrow(/add up/);
  });

  it('400s for a fixture id that is not in this area', async () => {
    const { prisma, service } = setup();
    prisma.floorFixture.findMany.mockResolvedValue([{ id: 'f-1' }]);
    const fixture = {
      id: 'f-elsewhere',
      kind: 'wall' as const,
      x: 0,
      y: 0,
      width: 100,
      height: 8,
      rotation: 0,
    };
    const err = await service
      .saveLayout(
        R,
        'area-1',
        { expectedVersion: 3, tables: [], fixtures: [fixture] },
        'u',
      )
      .catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'FLOOR_LAYOUT_INVALID',
      details: { ids: ['f-elsewhere'] },
    });
    expect(prisma.floorFixture.findMany).toHaveBeenCalledWith({
      where: { restaurantId: R, areaId: 'area-1' },
      select: { id: true },
    });
    expect(prisma.floorFixture.deleteMany).not.toHaveBeenCalled();
  });

  it('saves tables and the full fixture set, then emits floor:updated', async () => {
    const { prisma, service, events, tableService } = setup();
    prisma.table.findMany.mockResolvedValue([
      storedTable(),
      storedTable({
        id: 't-2',
        areaId: 'area-2',
        seatLayout: { top: 1, right: 1, bottom: 1, left: 1 },
      }),
    ]);
    prisma.floorFixture.findMany.mockResolvedValue([
      { id: 'f-1' },
      { id: 'f-2' },
    ]);
    prisma.floorArea.update.mockResolvedValue({ layoutVersion: 9 });
    tableService.findAll.mockResolvedValue([]);
    const order: string[] = [];
    prisma.$transaction.mockImplementation(
      async (cb: (tx: unknown) => unknown) => {
        const out = await cb(prisma);
        order.push('commit');
        return out;
      },
    );
    events.emit.mockImplementation(() => order.push('emit'));

    await service.saveLayout(
      R,
      'area-1',
      {
        expectedVersion: 3,
        tables: [
          layoutTable({ rotation: 45, section: null }),
          // Moved in from area-2 and turned into a round table: its stored
          // per-side layout no longer applies.
          layoutTable({ id: 't-2', x: 300, shape: 'round' }),
        ],
        fixtures: [
          {
            id: 'f-1',
            kind: 'bar_counter',
            x: 0,
            y: 0,
            width: 300,
            height: 60,
            rotation: 0,
          },
          {
            kind: 'pillar',
            x: 500,
            y: 500,
            width: 40,
            height: 40,
            rotation: 0,
            color: 'muted',
          },
        ],
      },
      'u',
    );

    expect(prisma.table.update).toHaveBeenCalledWith({
      where: { id: 't-1', restaurantId: R },
      data: {
        areaId: 'area-1',
        position: { x: 100, y: 100 },
        dimensions: { width: 100, height: 100 },
        rotation: 45,
        shape: 'square',
      },
    });
    expect(prisma.table.update).toHaveBeenCalledWith({
      where: { id: 't-2', restaurantId: R },
      data: expect.objectContaining({
        areaId: 'area-1',
        shape: 'round',
        seatLayout: Prisma.DbNull,
        position: { x: 300, y: 100, section: 'Window' },
      }),
    });
    // The area the table left gets its version bumped too.
    expect(prisma.floorArea.update).toHaveBeenCalledWith({
      where: { id: 'area-2', restaurantId: R },
      data: { layoutVersion: { increment: 1 } },
      select: { layoutVersion: true },
    });
    expect(prisma.floorFixture.deleteMany).toHaveBeenCalledWith({
      where: { restaurantId: R, areaId: 'area-1', id: { notIn: ['f-1'] } },
    });
    expect(prisma.floorFixture.update).toHaveBeenCalledWith({
      where: { id: 'f-1', restaurantId: R },
      data: expect.objectContaining({ kind: 'bar_counter', sortOrder: 0 }),
    });
    expect(prisma.floorFixture.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          kind: 'pillar',
          restaurantId: R,
          areaId: 'area-1',
          color: 'muted',
          sortOrder: 1,
        }),
      ],
    });

    const floorEvents = events.emit.mock.calls.filter(
      ([name]) => name === FLOOR_UPDATED_EVENT,
    );
    expect(floorEvents.map(([, e]) => e)).toEqual([
      expect.objectContaining({
        businessId: R,
        areaId: 'area-1',
        layoutVersion: 4,
        reason: 'layout',
      }),
      expect.objectContaining({
        businessId: R,
        areaId: 'area-2',
        layoutVersion: 9,
        reason: 'table',
      }),
    ]);
    expect(order.indexOf('commit')).toBeLessThan(order.indexOf('emit'));
    expect(tableService.findAll).toHaveBeenCalledWith(R, { areaId: 'area-1' });
  });
});

describe('FloorPlanService areas', () => {
  it('refuses to delete an area that still has tables', async () => {
    const { prisma, service, events } = setup();
    prisma.table.count.mockResolvedValue(2);
    const err = await service
      .deleteArea(R, 'area-1', 'u')
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'FLOOR_AREA_NOT_EMPTY',
      details: { tableCount: 2 },
    });
    expect(prisma.table.count).toHaveBeenCalledWith({
      where: { restaurantId: R, areaId: 'area-1' },
    });
    expect(prisma.floorArea.deleteMany).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('deletes an empty area with its fixtures, scoped to the business', async () => {
    const { prisma, service } = setup();
    await service.deleteArea(R, 'area-1', 'u');
    expect(prisma.floorFixture.deleteMany).toHaveBeenCalledWith({
      where: { restaurantId: R, areaId: 'area-1' },
    });
    expect(prisma.floorArea.deleteMany).toHaveBeenCalledWith({
      where: { id: 'area-1', restaurantId: R },
    });
  });

  it('refuses to shrink the canvas below a table', async () => {
    const { prisma, service } = setup();
    prisma.table.findMany.mockResolvedValue([
      {
        id: 't-9',
        position: { x: 900, y: 10 },
        dimensions: { width: 100, height: 100 },
        shape: 'square',
        capacity: 4,
      },
    ]);
    const err = await service
      .updateArea(R, 'area-1', { width: 800 }, 'u')
      .catch((e: unknown) => e);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'FLOOR_LAYOUT_INVALID',
      details: { ids: ['t-9'] },
    });
  });

  it('caps the number of areas per business', async () => {
    const { prisma, service } = setup();
    prisma.floorArea.count.mockResolvedValue(30);
    const err = await service
      .createArea(R, { name: 'Roof' }, 'u')
      .catch((e: unknown) => e);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'FLOOR_AREA_LIMIT',
    });
  });

  it('lists areas with their tables and fixtures in one call', async () => {
    const { prisma, service, tableService } = setup();
    prisma.floorArea.findMany.mockResolvedValue([{ ...AREA, fixtures: [] }]);
    tableService.findAll.mockResolvedValue([
      {
        id: 't-1',
        areaId: 'area-1',
        shape: 'rectangle',
        capacity: 6,
        dimensions: null,
      },
      {
        id: 't-2',
        areaId: null,
        shape: 'round',
        capacity: 2,
        dimensions: { width: 90, height: 90 },
      },
    ]);
    const result = await service.listAreas(R);
    expect(prisma.floorArea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: R },
        include: {
          fixtures: expect.objectContaining({ where: { restaurantId: R } }),
        },
      }),
    );
    expect(result.areas[0].tables).toEqual([
      expect.objectContaining({
        id: 't-1',
        dimensions: { width: 180, height: 90 },
      }),
    ]);
    expect(result.unassignedTables).toEqual([
      expect.objectContaining({
        id: 't-2',
        dimensions: { width: 90, height: 90 },
      }),
    ]);
  });
});

describe('FloorPlanService fixtures', () => {
  it('creates a fixture at its kind’s default size and bumps the version', async () => {
    const { prisma, service, events } = setup();
    prisma.floorFixture.create.mockResolvedValue({ id: 'f-new' });
    await service.createFixture(R, 'area-1', { kind: 'pillar', x: 10, y: 10 });
    expect(prisma.floorFixture.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: R,
        areaId: 'area-1',
        width: 40,
        height: 40,
        rotation: 0,
      }),
    });
    expect(events.emit).toHaveBeenCalledWith(
      FLOOR_UPDATED_EVENT,
      expect.objectContaining({ areaId: 'area-1', reason: 'fixture' }),
    );
  });

  it('404s for a fixture of another area or business', async () => {
    const { prisma, service } = setup();
    prisma.floorFixture.findFirst.mockResolvedValue(null);
    await expect(
      service.updateFixture(R, 'area-1', 'f-x', { x: 5 }),
    ).rejects.toThrow('Fixture f-x not found');
    expect(prisma.floorFixture.findFirst).toHaveBeenCalledWith({
      where: { id: 'f-x', areaId: 'area-1', restaurantId: R },
    });
  });
});

describe('withFootprint', () => {
  it('keeps stored dimensions and derives missing ones', () => {
    const row = (dimensions: unknown) =>
      withFootprint({ shape: 'booth', capacity: 4, dimensions } as never)
        .dimensions;
    expect(row(null)).toEqual({ width: 120, height: 80 });
    expect(row({ width: 150 })).toEqual({ width: 150, height: 80 });
  });
});

describe('SaveFloorLayoutDto validation', () => {
  const errorsFor = async (body: unknown) => {
    const dto = plainToInstance(SaveFloorLayoutDto, body);
    const errors = await validate(dto, { whitelist: true });
    return JSON.stringify(errors);
  };

  it('accepts a valid body', async () => {
    expect(
      await errorsFor({
        expectedVersion: 0,
        tables: [layoutTable({ seatLayout: null })],
        fixtures: [
          { kind: 'door', x: 0, y: 0, width: 80, height: 8, rotation: 90 },
        ],
      }),
    ).toBe('[]');
  });

  it('rejects out-of-range rotation, sizes, unknown shapes, kinds and colours', async () => {
    const out = await errorsFor({
      expectedVersion: -1,
      tables: [layoutTable({ rotation: 360, width: 5, shape: 'triangle' })],
      fixtures: [
        {
          kind: 'sofa',
          x: 0,
          y: 0,
          width: 1,
          height: 8,
          rotation: 0,
          color: '#ff0000',
        },
      ],
    });
    for (const field of [
      'expectedVersion',
      'rotation',
      'width',
      'shape',
      'kind',
      'color',
    ]) {
      expect(out).toContain(`"property":"${field}"`);
    }
  });

  it('rejects a seat layout side above the per-side limit', async () => {
    const out = await errorsFor({
      expectedVersion: 0,
      tables: [
        layoutTable({ seatLayout: { top: 30, right: 0, bottom: 0, left: 0 } }),
      ],
      fixtures: [],
    });
    expect(out).toContain('"property":"top"');
  });
});
