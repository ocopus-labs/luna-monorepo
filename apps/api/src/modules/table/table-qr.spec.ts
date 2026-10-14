// BE-OO-26 staff PIN read and BE-OO-29 resume, on TableService with plain
// mocks. Same ESM stubs as table.service.spec.ts.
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

import { NotFoundException } from '@nestjs/common';
import { TableService } from './table.service';
import {
  buildTableSession,
  ensureTableQrPin,
  redactTableQr,
  sessionWithoutQrSecrets,
} from 'src/lib/tables';

type Row = Record<string, any>;

function world(table: Row | null, settings: Row = {}) {
  const rows: Row[] = table ? [{ updatedAt: new Date(0), ...table }] : [];
  const prisma = {
    table: {
      findFirst: jest.fn(async ({ where }: any) => {
        const t = rows.find(
          (r) => r.id === where.id && r.restaurantId === where.restaurantId,
        );
        return t ? structuredClone(t) : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter(
          (r) =>
            r.id === where.id &&
            r.restaurantId === where.restaurantId &&
            (where.status === undefined || r.status === where.status) &&
            (where.updatedAt === undefined ||
              +r.updatedAt === +where.updatedAt),
        );
        hit.forEach((r) =>
          Object.assign(r, data, { updatedAt: new Date(+r.updatedAt + 1) }),
        );
        return { count: hit.length };
      }),
    },
    restaurant: { findUnique: jest.fn(async () => ({ settings })) },
  };
  const audit = { create: jest.fn() };
  const events = { emit: jest.fn() };
  const service = new TableService(
    prisma as never,
    audit as never,
    events as never,
  );
  return { service, prisma, audit, events, rows };
}

const seated = (session: Row | null = { startedAt: 'x', qrPin: '4821' }) => ({
  id: 't-1',
  restaurantId: 'r-1',
  status: 'occupied',
  currentSession: session,
  qrPausedAt: null,
});

describe('BE-OO-26: staff read the table PIN', () => {
  it('returns the session PIN and whether diners are asked for it', async () => {
    const { service } = world(seated(), { ordering: { qrTablePin: true } });
    expect(await service.getQrPin('r-1', 't-1')).toEqual({
      pin: '4821',
      required: true,
    });
  });

  it('generates and stores a PIN for a session that has none', async () => {
    const { service, rows } = world(seated({ startedAt: 'x', orderId: 'o-1' }));
    const { pin, required } = await service.getQrPin('r-1', 't-1');
    expect(pin).toMatch(/^\d{4}$/);
    expect(required).toBe(false);
    expect(rows[0].currentSession).toEqual({
      startedAt: 'x',
      orderId: 'o-1',
      qrPin: pin,
    });
    // Stable afterwards.
    expect((await service.getQrPin('r-1', 't-1')).pin).toBe(pin);
  });

  it('null for a table that is not seated, and 404 for another business’s table', async () => {
    const free = world({ ...seated(null), status: 'available' });
    expect((await free.service.getQrPin('r-1', 't-1')).pin).toBeNull();
    const err = await free.service.getQrPin('r-2', 't-1').catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
  });

  it('a lost race reads the winner’s PIN instead of overwriting it', async () => {
    const { prisma } = world(seated({ startedAt: 'x' }));
    let first = true;
    const realUpdate = prisma.table.updateMany;
    prisma.table.updateMany = jest.fn(async (args: any) => {
      if (first) {
        first = false;
        // Another request stored its PIN between our read and write.
        await realUpdate({
          where: { id: 't-1', restaurantId: 'r-1' },
          data: { currentSession: { startedAt: 'x', qrPin: '1234' } },
        });
      }
      return realUpdate(args);
    });
    expect(await ensureTableQrPin(prisma as never, 'r-1', 't-1')).toBe('1234');
  });

  it('every new session is started with a PIN', () => {
    const s = buildTableSession({
      source: 'manual',
      staffId: 'u-1',
      staffName: 'Asha',
    });
    expect(s.qrPin).toMatch(/^\d{4}$/);
  });
});

describe('BE-OO-29: staff resume QR ordering on a paused table', () => {
  it('clears qrPausedAt, audits it and tells the floor', async () => {
    const pausedAt = new Date('2026-10-07T10:00:00Z');
    const { service, rows, audit, events, prisma } = world({
      ...seated(),
      qrPausedAt: pausedAt,
    });
    const table = await service.resumeQrOrdering('r-1', 't-1', 'u-mgr');
    expect(rows[0].qrPausedAt).toBeNull();
    expect(table.qrPausedAt).toBeNull();
    expect(prisma.table.updateMany).toHaveBeenCalledWith({
      where: { id: 't-1', restaurantId: 'r-1' },
      data: { qrPausedAt: null },
    });
    expect(audit.create).toHaveBeenCalledWith(
      'r-1',
      'u-mgr',
      'QR_RESUME',
      'table',
      't-1',
      { pausedAt: pausedAt.toISOString() },
    );
    expect(events.emit).toHaveBeenCalled();
  });

  it('is a no-op on a table that is not paused (no audit row)', async () => {
    const { service, audit, prisma } = world(seated());
    await service.resumeQrOrdering('r-1', 't-1', 'u-mgr');
    expect(prisma.table.updateMany).not.toHaveBeenCalled();
    expect(audit.create).not.toHaveBeenCalled();
  });
});

describe('QR secrets on table reads (review follow-up)', () => {
  const row = {
    id: 't-1',
    currentSession: { startedAt: 'x', qrPin: '4821', qrPinDevices: ['h1'] },
  };
  it('keepPin keeps the PIN and drops the device hashes', () => {
    expect(redactTableQr(row, true).currentSession).toEqual({
      startedAt: 'x',
      qrPin: '4821',
    });
  });
  it('MCP output and audit rows drop both', () => {
    expect(redactTableQr(row).currentSession).toEqual({ startedAt: 'x' });
    expect(sessionWithoutQrSecrets(row.currentSession)).toEqual({
      startedAt: 'x',
    });
  });
  it('findById drops the PIN and the device hashes (staff use …/qr-pin)', async () => {
    const { service } = world({
      ...seated(),
      currentSession: row.currentSession,
    });
    const t = await service.findById('r-1', 't-1');
    expect(t?.currentSession).toEqual({ startedAt: 'x' });
  });
});
