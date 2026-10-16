jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
}));

import { CashDrawerService } from './cash-drawer.service';
import { drawerTotals } from './cash-drawer.totals';
import type { CashTransaction } from './interfaces/cash-drawer.interface';

/**
 * OFF-06 (offline-write-brief §8.3, BE-OFF-10): cash a till took offline is
 * attached to the session open when it was taken; a session closed since
 * gets it as late cash with its expected amount and variance recomputed; and
 * the close screen lists tills that may still hold offline sales.
 */

type Row = Record<string, any>;

const T0 = new Date('2026-10-16T04:30:00Z'); // 10:00 IST

function sessionsDb(sessions: Row[], devices: Row[] = []) {
  const audit: Row[] = [];
  const locks: string[] = [];
  const inWindow = (s: Row, at: Date) =>
    s.openedAt.getTime() <= at.getTime() &&
    (s.status === 'open' ||
      (s.closedAt && s.closedAt.getTime() > at.getTime()));
  const tx: any = {
    cashDrawerSession: {
      findFirst: async ({ where }: { where: Row }) => {
        if (where.id) {
          return (
            sessions.find(
              (s) => s.id === where.id && s.restaurantId === where.restaurantId,
            ) ?? null
          );
        }
        if (where.status === 'open' && !where.openedAt) {
          return (
            sessions.find(
              (s) =>
                s.status === 'open' && s.restaurantId === where.restaurantId,
            ) ?? null
          );
        }
        const at = where.openedAt.lte as Date;
        return (
          sessions
            .filter(
              (s) => s.restaurantId === where.restaurantId && inWindow(s, at),
            )
            .sort((a, b) => b.openedAt.getTime() - a.openedAt.getTime())[0] ??
          null
        );
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const s = sessions.find(
          (x) => x.id === where.id && x.restaurantId === where.restaurantId,
        )!;
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && 'push' in (v as Row))
            s[k] = [...(s[k] ?? []), (v as Row).push];
          else s[k] = v;
        }
        return s;
      },
    },
    $queryRawUnsafe: async (sql: string, ...args: string[]) => {
      locks.push(sql.includes('"id" = $1') ? `id:${args[0]}` : 'open');
      if (sql.includes('"id" = $1')) {
        const s = sessions.find(
          (x) => x.id === args[0] && x.restaurantId === args[1],
        );
        return s ? [{ id: s.id }] : [];
      }
      const open = sessions.find(
        (x) => x.status === 'open' && x.restaurantId === args[0],
      );
      return open ? [{ id: open.id }] : [];
    },
    auditLog: {
      create: async ({ data }: { data: Row }) => (audit.push(data), data),
    },
    device: {
      findMany: async ({ where }: { where: Row }) =>
        devices.filter(
          (d) =>
            d.restaurantId === where.restaurantId &&
            d.kind === 'shared' &&
            !d.revokedAt,
        ),
    },
  };
  return { tx, audit, locks };
}

const cash = (amount: number, at: Date): CashTransaction => ({
  id: `p-${amount}`,
  type: 'payment',
  amount,
  paymentId: `p-${amount}`,
  performedBy: 'u-staff',
  performedAt: at.toISOString(),
});

describe('CashDrawerService.recordOfflineCash (OFF-06)', () => {
  it('a session open at capture and still open: appended under the open-session lock', async () => {
    const sessions = [
      {
        id: 's1',
        restaurantId: 'r-1',
        status: 'open',
        openedAt: new Date(T0.getTime() - 3600_000),
        openingAmount: 1000,
        cashIn: [],
        cashOut: [],
      },
    ];
    const { tx, locks } = sessionsDb(sessions);
    const svc = new CashDrawerService(tx);
    const at = new Date(T0.getTime() - 600_000);
    await expect(
      svc.recordOfflineCash('r-1', cash(84, at), at, tx),
    ).resolves.toEqual({
      outcome: 'open',
      sessionId: 's1',
    });
    expect(locks).toEqual(['id:s1']);
    expect(sessions[0].cashIn).toHaveLength(1);
  });

  it('a session closed since: late cash, expected amount and variance recomputed, audited', async () => {
    const sessions = [
      {
        id: 's-closed',
        restaurantId: 'r-1',
        status: 'closed',
        openedAt: new Date(T0.getTime() - 5 * 3600_000),
        closedAt: new Date(T0.getTime() - 3600_000),
        openingAmount: 1000,
        cashIn: [cash(500, new Date(T0.getTime() - 4 * 3600_000))],
        cashOut: [],
        // Counted 1584 at close while the ledger said 1500: +84 over.
        expectedAmount: 1500,
        actualAmount: 1584,
        difference: 84,
      },
      {
        id: 's-open',
        restaurantId: 'r-1',
        status: 'open',
        openedAt: new Date(T0.getTime() - 1800_000),
        openingAmount: 0,
        cashIn: [],
        cashOut: [],
      },
    ];
    const { tx, audit, locks } = sessionsDb(sessions);
    const svc = new CashDrawerService(tx);
    const at = new Date(T0.getTime() - 2 * 3600_000);
    await expect(
      svc.recordOfflineCash('r-1', cash(84, at), at, tx),
    ).resolves.toEqual({
      outcome: 'late',
      sessionId: 's-closed',
    });
    const s = sessions[0];
    expect(locks).toEqual(['id:s-closed']);
    expect(s.cashIn.at(-1)).toMatchObject({ amount: 84, late: true });
    // The count explained: expected 1584, difference 0.
    expect(s.expectedAmount).toBe(1584);
    expect(s.difference).toBe(0);
    expect(audit[0]).toMatchObject({
      action: 'LATE_CASH',
      resourceId: 's-closed',
    });
    expect(drawerTotals(s)).toMatchObject({
      lateCashCount: 1,
      lateCashTotal: 84,
    });
    // The open session is untouched.
    expect(sessions[1].cashIn).toHaveLength(0);
  });

  it('no session open when the cash was taken: in no drawer', async () => {
    const sessions = [
      {
        id: 's-open',
        restaurantId: 'r-1',
        status: 'open',
        openedAt: T0,
        openingAmount: 0,
        cashIn: [],
        cashOut: [],
      },
    ];
    const { tx } = sessionsDb(sessions);
    const svc = new CashDrawerService(tx);
    const at = new Date(T0.getTime() - 600_000);
    await expect(
      svc.recordOfflineCash('r-1', cash(84, at), at, tx),
    ).resolves.toEqual({ outcome: 'none' });
    expect(sessions[0].cashIn).toHaveLength(0);
  });

  it('another business’s session is never used', async () => {
    const sessions = [
      {
        id: 's-other',
        restaurantId: 'r-2',
        status: 'open',
        openedAt: new Date(T0.getTime() - 3600_000),
        openingAmount: 0,
        cashIn: [],
        cashOut: [],
      },
    ];
    const { tx } = sessionsDb(sessions);
    const svc = new CashDrawerService(tx);
    await expect(
      svc.recordOfflineCash('r-1', cash(84, T0), T0, tx),
    ).resolves.toEqual({ outcome: 'none' });
  });
});

describe('CashDrawerService.devicesHoldingSales (OFF-06, close-time warning)', () => {
  it('lists tills with unsent commands, and tills not seen for 10 minutes since the session opened', async () => {
    const opened = new Date(T0.getTime() - 4 * 3600_000);
    const { tx } = sessionsDb(
      [],
      [
        {
          id: 'a',
          restaurantId: 'r-1',
          kind: 'shared',
          revokedAt: null,
          name: 'Counter A',
          seriesCode: 'A ',
          lastSeenAt: T0,
          outboxPending: 3,
          outboxPendingAt: T0,
        },
        {
          id: 'b',
          restaurantId: 'r-1',
          kind: 'shared',
          revokedAt: null,
          name: 'Counter B',
          seriesCode: 'B',
          lastSeenAt: new Date(T0.getTime() - 3600_000),
          outboxPending: 0,
          outboxPendingAt: null,
        },
        {
          id: 'c',
          restaurantId: 'r-1',
          kind: 'shared',
          revokedAt: null,
          name: 'Fine',
          seriesCode: null,
          lastSeenAt: T0,
          outboxPending: 0,
          outboxPendingAt: T0,
        },
        {
          id: 'd',
          restaurantId: 'r-1',
          kind: 'shared',
          revokedAt: null,
          name: 'Yesterday',
          seriesCode: null,
          lastSeenAt: new Date(opened.getTime() - 3600_000),
          outboxPending: null,
          outboxPendingAt: null,
        },
        {
          id: 'e',
          restaurantId: 'r-2',
          kind: 'shared',
          revokedAt: null,
          name: 'Other biz',
          seriesCode: null,
          lastSeenAt: T0,
          outboxPending: 9,
          outboxPendingAt: T0,
        },
      ],
    );
    const svc = new CashDrawerService(tx);
    const out = await svc.devicesHoldingSales('r-1', opened, T0);
    expect(out).toEqual([
      expect.objectContaining({
        id: 'a',
        code: 'A',
        outboxPending: 3,
        reason: 'unsynced',
      }),
      expect.objectContaining({ id: 'b', code: 'B', reason: 'silent' }),
    ]);
  });
});
