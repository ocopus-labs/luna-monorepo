/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method -- jest mock calls and decorator metadata reads */
/** Same ESM stubs as `table.service.spec.ts` (the common barrel reaches Better Auth). */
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

import { BadRequestException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { AuditLogService } from 'src/lib/common';
import type { PrismaService } from '../prisma/prisma.service';
import { TableService } from './table.service';
import type { CreateTableDto } from './dto';

/**
 * TABLE_NUMBER_RESERVED (consumer-pages-plan v2 §5.3): a table numbered like
 * a guest page word (`/<slug>/menu`) would shadow that page in its short
 * link, so create and rename refuse it before touching the database.
 */
function setup() {
  const prisma = {
    table: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue({
        id: 't-1',
        restaurantId: 'r-1',
        tableNumber: 'T1',
        displayName: 'T1',
        status: 'available',
      }),
      update: jest.fn(),
      create: jest.fn(),
    },
  };
  const service = new TableService(
    prisma as unknown as PrismaService,
    { create: jest.fn() } as unknown as AuditLogService,
    { emit: jest.fn() } as unknown as EventEmitter2,
  );
  return { service, prisma };
}

async function codeOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(BadRequestException);
  return (e as BadRequestException).getResponse() as {
    code?: string;
    details?: unknown;
  };
}

describe('TableService: reserved table numbers', () => {
  it.each(['menu', 'Checkout', 'account', 'i', 'cart'])(
    'create refuses %s with TABLE_NUMBER_RESERVED, no query',
    async (tableNumber) => {
      const { service, prisma } = setup();
      const res = await codeOf(
        service.create(
          'r-1',
          {
            tableNumber,
            displayName: tableNumber,
            capacity: 2,
          } as CreateTableDto,
          'u-1',
        ),
      );
      expect(res).toMatchObject({
        code: 'TABLE_NUMBER_RESERVED',
        details: { tableNumber },
      });
      expect(prisma.table.findUnique).not.toHaveBeenCalled();
      expect(prisma.table.create).not.toHaveBeenCalled();
    },
  );

  it('rename refuses a page word and writes nothing', async () => {
    const { service, prisma } = setup();
    const res = await codeOf(
      service.update('r-1', 't-1', { tableNumber: 'home' }, 'u-1'),
    );
    expect(res.code).toBe('TABLE_NUMBER_RESERVED');
    expect(prisma.table.update).not.toHaveBeenCalled();
  });
});
