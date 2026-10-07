/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- jest asymmetric matchers (expect.objectContaining) are typed any */
// Same ESM stubs as `table.service.spec.ts`.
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
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { Prisma } from '@prisma/client';
import { TableService } from './table.service';

describe('TableService — floor plan geometry', () => {
  const AREA = { id: 'area-1', restaurantId: 'r-1', width: 1200, height: 800 };

  function setup() {
    const prisma = {
      table: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn(),
        create: jest.fn((args: { data: Record<string, unknown> }) => ({
          id: 't-new',
          status: 'available',
          ...args.data,
        })),
        update: jest.fn((args: { data: Record<string, unknown> }) => ({
          id: 't-1',
          status: 'available',
          areaId: 'area-1',
          ...args.data,
        })),
      },
      floorArea: {
        findFirst: jest.fn().mockResolvedValue(AREA),
        count: jest.fn().mockResolvedValue(1),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({ layoutVersion: 4 }),
      },
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
      cb(prisma),
    );
    const emitter = { emit: jest.fn() };
    const service = new TableService(
      prisma as never,
      { create: jest.fn() } as never,
      emitter as never,
    );
    return { prisma, emitter, service };
  }

  const existing = (over: Record<string, unknown> = {}) => ({
    id: 't-1',
    restaurantId: 'r-1',
    tableNumber: 'T1',
    areaId: 'area-1',
    capacity: 4,
    shape: 'square',
    position: { x: 100, y: 100, section: 'Window' },
    dimensions: { width: 100, height: 100 },
    seatLayout: null,
    settings: {},
    ...over,
  });

  it('create derives the footprint from shape and seats and files the table in the default area', async () => {
    const { prisma, emitter, service } = setup();
    await service.create(
      'r-1',
      {
        tableNumber: 'T9',
        displayName: 'T9',
        capacity: 8,
        shape: 'rectangle',
        position: { x: 40, y: 40 },
      },
      'u',
    );
    expect(prisma.table.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: 'r-1',
        areaId: 'area-1',
        dimensions: { width: 220, height: 100 },
        rotation: 0,
      }),
    });
    // First area by sort order, scoped to the business.
    expect(prisma.floorArea.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'r-1' } }),
    );
    expect(emitter.emit).toHaveBeenCalledWith(
      'floor.updated',
      expect.objectContaining({
        areaId: 'area-1',
        layoutVersion: 4,
        reason: 'table',
      }),
    );
  });

  it('create rejects a seat layout that does not match the capacity', async () => {
    const { prisma, service } = setup();
    await expect(
      service.create(
        'r-1',
        {
          tableNumber: 'T9',
          displayName: 'T9',
          capacity: 4,
          shape: 'square',
          position: { x: 0, y: 0 },
          seatLayout: { top: 2, right: 0, bottom: 1, left: 0 },
        },
        'u',
      ),
    ).rejects.toThrow(/add up/);
    expect(prisma.table.create).not.toHaveBeenCalled();
  });

  it('create 404s for an areaId of another business', async () => {
    const { prisma, service } = setup();
    prisma.floorArea.findFirst.mockResolvedValue(null);
    await expect(
      service.create(
        'r-1',
        {
          tableNumber: 'T9',
          displayName: 'T9',
          capacity: 4,
          position: { x: 0, y: 0 },
          areaId: 'area-of-someone-else',
        },
        'u',
      ),
    ).rejects.toThrow(/not found/);
    expect(prisma.floorArea.findFirst).toHaveBeenCalledWith({
      where: { id: 'area-of-someone-else', restaurantId: 'r-1' },
    });
    expect(prisma.table.create).not.toHaveBeenCalled();
  });

  it('a capacity change re-derives an untouched default size and drops a stale seat layout', async () => {
    const { prisma, service } = setup();
    prisma.table.findFirst.mockResolvedValue(
      existing({ seatLayout: { top: 1, right: 1, bottom: 1, left: 1 } }),
    );
    await service.update('r-1', 't-1', { capacity: 8 }, 'u');
    expect(prisma.table.update).toHaveBeenCalledWith({
      where: { id: 't-1', restaurantId: 'r-1' },
      data: expect.objectContaining({
        capacity: 8,
        dimensions: { width: 140, height: 140 },
        seatLayout: Prisma.DbNull,
      }),
    });
  });

  it('keeps a hand-set size on a capacity change', async () => {
    const { prisma, service } = setup();
    prisma.table.findFirst.mockResolvedValue(
      existing({ dimensions: { width: 130, height: 110 } }),
    );
    await service.update('r-1', 't-1', { capacity: 6 }, 'u');
    const data = prisma.table.update.mock.calls[0][0].data;
    expect(data.dimensions).toBeUndefined();
  });

  it('merges a partial position and keeps the section', async () => {
    const { prisma, service } = setup();
    prisma.table.findFirst.mockResolvedValue(existing());
    await service.update('r-1', 't-1', { position: { x: 300 } }, 'u');
    expect(prisma.table.update.mock.calls[0][0].data.position).toEqual({
      x: 300,
      y: 100,
      section: 'Window',
    });
  });

  it('400s when a move would leave the canvas', async () => {
    const { prisma, service } = setup();
    prisma.table.findFirst.mockResolvedValue(existing());
    await expect(
      service.update('r-1', 't-1', { position: { x: 1150 } }, 'u'),
    ).rejects.toThrow(/canvas width/);
    expect(prisma.table.update).not.toHaveBeenCalled();
  });

  it('bumps the area layout version on a geometry change only', async () => {
    const { prisma, service } = setup();
    prisma.table.findFirst.mockResolvedValue(existing());
    await service.update('r-1', 't-1', { rotation: 90 }, 'u');
    expect(prisma.floorArea.update).toHaveBeenCalledWith({
      where: { id: 'area-1', restaurantId: 'r-1' },
      data: { layoutVersion: { increment: 1 } },
      select: { layoutVersion: true },
    });

    prisma.floorArea.update.mockClear();
    await service.update(
      'r-1',
      't-1',
      { settings: { isReservable: false } },
      'u',
    );
    expect(prisma.floorArea.update).not.toHaveBeenCalled();
  });
});
