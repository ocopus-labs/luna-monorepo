jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CashDrawerService } from './cash-drawer.service';
import { drawerTotals } from './cash-drawer.totals';
import type { CashTransaction } from './interfaces/cash-drawer.interface';

/**
 * Cash drawer money path (BE-FIN-01/-02/-03/-23, D6). A small in-memory db:
 * `$transaction` callbacks run one at a time (the effect of the
 * `SELECT … FOR UPDATE` row lock on the open session), a transaction that
 * throws is rolled back, and the partial unique index "one open session per
 * business" is enforced on create (P2002).
 */

type Row = Record<string, any>;

function makeDb(
  seed: { sessions?: Row[]; currency?: string; settings?: unknown } = {},
) {
  const state = {
    sessions: (seed.sessions ?? []).map((s) => ({
      cashIn: [],
      cashOut: [],
      notes: null,
      closedById: null,
      closedAt: null,
      expectedAmount: null,
      actualAmount: null,
      difference: null,
      denominations: null,
      openedAt: new Date('2026-10-08T03:32:00Z'),
      ...s,
    })) as Row[],
    audit: [] as Row[],
    locks: 0,
  };
  let seq = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const users: Record<string, string> = {
    'u-priya': 'Priya',
    'u-ravi': 'Ravi',
    'u-asha': 'Asha',
  };
  const matchSession = (s: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => s[k] === v);
  const withUsers = (s: Row | undefined) =>
    s
      ? structuredClone({
          ...s,
          openedBy: s.openedById
            ? { id: s.openedById, name: users[s.openedById] ?? null }
            : null,
          closedBy: s.closedById
            ? { id: s.closedById, name: users[s.closedById] ?? null }
            : null,
        })
      : null;

  const client: any = {
    business: {
      findUnique: async () => ({
        currency: seed.currency ?? 'INR',
        settings: seed.settings ?? {},
      }),
    },
    user: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.map((id) => ({ id, name: users[id] ?? null })),
    },
    auditLog: {
      create: async ({ data }: { data: Row }) => {
        state.audit.push(data);
        return data;
      },
    },
    $queryRawUnsafe: async (sql: string, businessId: string) => {
      expect(sql).toMatch(/FOR UPDATE/);
      state.locks += 1;
      const open = state.sessions.find(
        (s) => s.businessId === businessId && s.status === 'open',
      );
      return open ? [{ id: open.id }] : [];
    },
    cashDrawerSession: {
      findFirst: async ({ where }: { where: Row }) =>
        withUsers(state.sessions.find((s) => matchSession(s, where))),
      findMany: async ({ where }: { where: Row }) =>
        state.sessions
          .filter((s) => matchSession(s, where))
          .map((s) => withUsers(s)),
      count: async ({ where }: { where: Row }) =>
        state.sessions.filter((s) => matchSession(s, where)).length,
      create: async ({ data }: { data: Row }) => {
        // The partial unique index cash_drawer_sessions_one_open.
        if (
          state.sessions.some(
            (s) => s.businessId === data.businessId && s.status === 'open',
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }
        const row = {
          id: `00000000-0000-4000-8000-00000000000${++seq}`,
          cashIn: [],
          cashOut: [],
          notes: null,
          closedById: null,
          closedAt: null,
          expectedAmount: null,
          actualAmount: null,
          difference: null,
          denominations: null,
          openedAt: new Date(),
          ...data,
        };
        state.sessions.push(row);
        return { id: row.id };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const rows = state.sessions.filter((s) => matchSession(s, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      },
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = state.sessions.find((s) => matchSession(s, where));
        if (!row) throw new Error('not found');
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && 'push' in (v as Row)) {
            row[k] = [...(row[k] ?? []), structuredClone((v as Row).push)];
          } else row[k] = v;
        }
        return row;
      },
    },
    $transaction: (cb: (tx: any) => Promise<unknown>) => {
      const run = chain.then(async () => {
        const snapshot = structuredClone({
          sessions: state.sessions,
          audit: state.audit,
        });
        try {
          return await cb(client);
        } catch (error) {
          state.sessions = snapshot.sessions;
          state.audit = snapshot.audit;
          throw error;
        }
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
  return { state, client, service: new CashDrawerService(client) };
}

const sale = (
  id: string,
  amount: number,
  extra: Partial<CashTransaction> = {},
): CashTransaction => ({
  id,
  type: 'payment',
  amount,
  orderId: `o-${id}`,
  orderNumber: `ORD-${id}`,
  paymentId: `p-${id}`,
  performedBy: 'u-asha',
  performedAt: new Date('2026-10-08T05:00:00Z').toISOString(),
  ...extra,
});

const OPEN = {
  id: '00000000-0000-4000-8000-0000000000aa',
  businessId: 'r-1',
  status: 'open',
  openedById: 'u-ravi',
  openingAmount: 2000,
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (
      (e as ConflictException | BadRequestException).getResponse() as {
        code?: string;
      }
    ).code;
  }
  return 'resolved';
};

describe('drawerTotals (BE-FIN-01)', () => {
  it('computes the expected amount in minor units', () => {
    const totals = drawerTotals({
      openingAmount: '2000.00',
      cashIn: [sale('a', 100.1), sale('b', 200.2)],
      cashOut: [{ ...sale('c', 50), type: 'refund' }],
    });
    expect(totals.expectedAmount).toBe(2250.3);
    expect(totals).toMatchObject({
      openingAmount: 2000,
      salesCount: 2,
      salesTotal: 300.3,
      refundsCount: 1,
      refundsTotal: 50,
      cashInCount: 2,
      cashOutCount: 1,
    });
  });

  it('keeps payouts and adjustments on their own lines', () => {
    const totals = drawerTotals({
      openingAmount: 1000,
      cashIn: [sale('a', 300), { ...sale('adj', -20), type: 'adjustment' }],
      cashOut: [{ ...sale('po', 100), type: 'payout' }],
    });
    expect(totals).toMatchObject({
      salesTotal: 300,
      adjustmentsTotal: -20,
      payoutsTotal: 100,
      refundsTotal: 0,
      expectedAmount: 1180,
    });
  });
});

describe('CashDrawerService', () => {
  it('current: the open drawer carries the server expected amount, and close records the same', async () => {
    const { service } = makeDb({ sessions: [OPEN] });
    await service.recordTransaction('r-1', sale('a', 100.1));
    await service.recordTransaction('r-1', sale('b', 200.2));
    await service.recordTransaction('r-1', {
      ...sale('c', 50),
      type: 'refund',
    });

    const current = await service.getCurrentSession('r-1');
    expect(current.session?.expectedAmount).toBe(2250.3);
    expect(current.session?.totals.expectedAmount).toBe(2250.3);
    expect(current.session?.movements).toHaveLength(3);
    expect(current.session?.movements.find((m) => m.id === 'c')).toMatchObject({
      kind: 'refund',
      direction: 'out',
      amount: -50,
    });
    expect(current.session?.openedBy).toEqual({ id: 'u-ravi', name: 'Ravi' });
    expect(current.varianceNoteThreshold).toBe(100);

    const closed = await service.closeDrawer('r-1', 'u-ravi', {
      actualAmount: 2250.3,
    });
    expect(closed.session.expectedAmount).toBe(2250.3);
    expect(closed.session.difference).toBe(0);
    expect(closed.session.status).toBe('closed');
  });

  it('current: closed drawer returns the last close', async () => {
    const { service } = makeDb({
      sessions: [
        {
          ...OPEN,
          status: 'closed',
          closedById: 'u-ravi',
          closedAt: new Date('2026-10-07T17:40:00Z'),
          difference: -40,
        },
      ],
    });
    const current = await service.getCurrentSession('r-1');
    expect(current.session).toBeNull();
    expect(current.lastClosed).toMatchObject({
      closedBy: { id: 'u-ravi', name: 'Ravi' },
      difference: -40,
    });
  });

  it('marks the cash part of a split sale', async () => {
    const { service } = makeDb({ sessions: [OPEN] });
    await service.recordTransaction('r-1', sale('s', 60, { split: true }));
    await service.recordTransaction(
      'r-1',
      sale('legacy', 10, { description: 'Cash (split) payment for order 1' }),
    );
    const { session } = await service.getCurrentSession('r-1');
    expect(session?.movements.map((m) => m.kind)).toEqual([
      'split_sale',
      'split_sale',
    ]);
    expect(session?.expectedAmount).toBe(2070);
  });

  describe('open (BE-FIN-02)', () => {
    it('two concurrent opens: one session, the other 409 DRAWER_ALREADY_OPEN naming it', async () => {
      const { state, service } = makeDb();
      const results = await Promise.allSettled([
        service.openDrawer('r-1', 'u-priya', { openingAmount: 2000 }),
        service.openDrawer('r-1', 'u-ravi', { openingAmount: 1500 }),
      ]);
      expect(state.sessions.filter((s) => s.status === 'open')).toHaveLength(1);
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(rejected).toHaveLength(1);
      const err = (rejected[0] as PromiseRejectedResult).reason;
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse()).toMatchObject({
        code: 'DRAWER_ALREADY_OPEN',
        details: { sessionId: state.sessions[0].id },
      });
      // The audit row of the loser rolled back with it.
      expect(state.audit.filter((a) => a.action === 'OPEN')).toHaveLength(1);
    });

    it('opening over an open drawer is 409 with the open session', async () => {
      const { service } = makeDb({ sessions: [OPEN] });
      await expect(
        codeOf(service.openDrawer('r-1', 'u-ravi', { openingAmount: 10 })),
      ).resolves.toBe('DRAWER_ALREADY_OPEN');
    });

    it('another business can open its own drawer', async () => {
      const { service } = makeDb({ sessions: [OPEN] });
      const { session } = await service.openDrawer('r-2', 'u-ravi', {
        openingAmount: 500,
      });
      expect(session).toMatchObject({ status: 'open', openingAmount: 500 });
    });
  });

  describe("close someone else's drawer (QA P2-7)", () => {
    it('STAFF cannot close a drawer another person opened (403 DRAWER_CLOSE_NOT_OPENER), nothing written', async () => {
      const { state, service } = makeDb({ sessions: [OPEN] });
      expect(
        await codeOf(
          service.closeDrawer(
            'r-1',
            'u-asha',
            { actualAmount: 2000 },
            { role: 'staff', blind: true },
          ),
        ),
      ).toBe('DRAWER_CLOSE_NOT_OPENER');
      // No role at all is not a manager either.
      expect(
        await codeOf(
          service.closeDrawer('r-1', 'u-asha', { actualAmount: 2000 }),
        ),
      ).toBe('DRAWER_CLOSE_NOT_OPENER');
      expect(state.sessions[0]).toMatchObject({ status: 'open' });
      expect(state.audit).toHaveLength(0);
    });

    it('the opener closes their own drawer as STAFF', async () => {
      const { service } = makeDb({ sessions: [OPEN] });
      const closed = await service.closeDrawer(
        'r-1',
        'u-ravi',
        { actualAmount: 2000 },
        { role: 'staff', blind: true },
      );
      expect(closed.session.status).toBe('closed');
    });

    it("a manager may close it; the variance stays the opener's", async () => {
      const { state, service } = makeDb({ sessions: [OPEN] });
      const closed = await service.closeDrawer(
        'r-1',
        'u-asha',
        { actualAmount: 1990 },
        { role: 'manager' },
      );
      expect(closed.session.difference).toBe(-10);
      expect(closed.session.closedBy).toEqual({ id: 'u-asha', name: 'Asha' });
      expect(closed.session.varianceOwner).toEqual({
        id: 'u-ravi',
        name: 'Ravi',
      });
      const audit = state.audit.find((a) => a.action === 'CLOSE');
      expect(audit?.details).toMatchObject({
        difference: -10,
        openedBy: 'u-ravi',
        closedForOpener: true,
      });
    });

    it('canCloseOthers is MANAGER and above', () => {
      expect(CashDrawerService.canCloseOthers('staff')).toBe(false);
      expect(CashDrawerService.canCloseOthers('accountant')).toBe(false);
      expect(CashDrawerService.canCloseOthers(null)).toBe(false);
      for (const r of [
        'manager',
        'restaurant_owner',
        'franchise_owner',
        'super_admin',
      ]) {
        expect(CashDrawerService.canCloseOthers(r)).toBe(true);
      }
    });
  });

  describe('close (BE-FIN-03)', () => {
    it('concurrent closes: one closed row, the other 409 DRAWER_NOT_OPEN', async () => {
      const { state, service } = makeDb({ sessions: [OPEN] });
      const results = await Promise.allSettled([
        service.closeDrawer('r-1', 'u-ravi', { actualAmount: 2000 }),
        service.closeDrawer(
          'r-1',
          'u-asha',
          { actualAmount: 1990 },
          { role: 'manager' },
        ),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const err = (
        results.find((r) => r.status === 'rejected') as PromiseRejectedResult
      ).reason;
      expect(err.getResponse()).toMatchObject({ code: 'DRAWER_NOT_OPEN' });
      // The winner's count is the one stored; the loser never overwrote it.
      expect(state.sessions[0]).toMatchObject({
        status: 'closed',
        closedById: 'u-ravi',
        actualAmount: 2000,
      });
      expect(state.audit.filter((a) => a.action === 'CLOSE')).toHaveLength(1);
    });

    it('a close for a session that is no longer the open one is refused', async () => {
      const { service } = makeDb({ sessions: [OPEN] });
      await expect(
        codeOf(
          service.closeDrawer('r-1', 'u-ravi', {
            actualAmount: 2000,
            sessionId: '00000000-0000-4000-8000-0000000000bb',
          }),
        ),
      ).resolves.toBe('DRAWER_NOT_OPEN');
    });

    it.each(['payment-first', 'close-first'])(
      'a cash sale interleaved with close is in cashIn AND expected, or not recorded at all (%s)',
      async (order) => {
        const { state, service } = makeDb({ sessions: [OPEN] });
        const record = () => service.recordTransaction('r-1', sale('x', 300));
        const close = () =>
          service.closeDrawer('r-1', 'u-ravi', {
            actualAmount: 2000,
            notes: 'counted',
          });
        const [a, b] =
          order === 'payment-first'
            ? await Promise.all([record(), close()])
            : await Promise.all([close(), record()]).then(
                ([c, r]) => [r, c] as const,
              );
        const recorded = a as boolean;
        const closed = b as Awaited<ReturnType<typeof close>>;
        const row = state.sessions[0];
        if (recorded) {
          expect(row.cashIn).toHaveLength(1);
          expect(closed.session.expectedAmount).toBe(2300);
          expect(closed.session.difference).toBe(-300);
        } else {
          expect(row.cashIn).toHaveLength(0);
          expect(closed.session.expectedAmount).toBe(2000);
        }
      },
    );

    it('a note-required refusal names the difference to a manager, never to a blind count', async () => {
      const detailsOf = async (blind: boolean) => {
        const { service } = makeDb({ sessions: [OPEN] });
        try {
          await service.closeDrawer(
            'r-1',
            'u-ravi',
            { actualAmount: 1000 },
            { blind },
          );
        } catch (e) {
          return (
            e as { getResponse: () => { code: string; details: object } }
          ).getResponse();
        }
        throw new Error('expected DRAWER_NOTE_REQUIRED');
      };
      const manager = await detailsOf(false);
      expect(manager.code).toBe('DRAWER_NOTE_REQUIRED');
      expect(manager.details).toHaveProperty('difference');
      const staff = await detailsOf(true);
      expect(staff.code).toBe('DRAWER_NOTE_REQUIRED');
      expect(staff.details).not.toHaveProperty('difference');
    });

    it('a cash sale after the close is not recorded into the closed session', async () => {
      const { state, service } = makeDb({ sessions: [OPEN] });
      await service.closeDrawer('r-1', 'u-ravi', { actualAmount: 2000 });
      await expect(
        service.recordTransaction('r-1', sale('late', 300)),
      ).resolves.toBe(false);
      expect(state.sessions[0].cashIn).toHaveLength(0);
    });

    it('no open drawer: recordTransaction returns false (BE-FIN-24)', async () => {
      const { service } = makeDb();
      await expect(
        service.recordTransaction('r-1', sale('x', 10)),
      ).resolves.toBe(false);
    });

    describe('unrecordedCashWarning (bench #5)', () => {
      const CLOSED = { ...OPEN, status: 'closed' };

      it('CQ-3: a business that has never opened a drawer is warned too (required by default)', async () => {
        const { service } = makeDb({
          sessions: [{ ...CLOSED, businessId: 'r-other' }],
        });
        await expect(
          service.unrecordedCashWarning('r-1', 'payment'),
        ).resolves.toMatchObject({ code: 'CASH_NOT_IN_DRAWER' });
      });

      it('CQ-3: a business that opted out of drawers gets no warning, history or not', async () => {
        for (const sessions of [[], [CLOSED]]) {
          const { service } = makeDb({
            sessions,
            settings: { cashDrawerRequired: false },
          });
          await expect(
            service.unrecordedCashWarning('r-1', 'payment'),
          ).resolves.toBeUndefined();
        }
      });

      it('a business that uses drawers, with none open, is warned', async () => {
        const { service } = makeDb({ sessions: [CLOSED] });
        await expect(
          service.recordTransaction('r-1', sale('x', 10)),
        ).resolves.toBe(false);
        const warning = await service.unrecordedCashWarning('r-1', 'payment');
        expect(warning).toEqual({
          code: 'CASH_NOT_IN_DRAWER',
          message: expect.stringMatching(/No cash drawer is open/),
        });
        const refund = await service.unrecordedCashWarning('r-1', 'refund');
        expect(refund?.message).toMatch(/refund/);
      });

      it('reads the drawer rule from the business itself', async () => {
        const { client, service } = makeDb({ sessions: [CLOSED] });
        const spy = jest.spyOn(client.business, 'findUnique');
        await service.unrecordedCashWarning('r-1', 'payment');
        expect(spy).toHaveBeenCalledWith({
          where: { id: 'r-1' },
          select: { settings: true },
        });
      });

      it('never throws: a failed lookup still warns (the cash is in no drawer)', async () => {
        const { client, service } = makeDb();
        client.business.findUnique = () => Promise.reject(new Error('db down'));
        await expect(
          service.unrecordedCashWarning('r-1', 'payment'),
        ).resolves.toMatchObject({ code: 'CASH_NOT_IN_DRAWER' });
      });
    });

    describe('usesDrawers / drawerStatus (CQ-3)', () => {
      const CLOSED = { ...OPEN, status: 'closed' };

      it('a brand-new business (no drawer history, no setting) needs a drawer for cash', async () => {
        const { service } = makeDb();
        await expect(service.usesDrawers('r-1')).resolves.toBe(true);
        await expect(service.hasDrawerHistory('r-1')).resolves.toBe(false);
        await expect(service.drawerStatus('r-1')).resolves.toEqual({
          open: false,
          required: true,
        });
      });

      it('an opted-out business takes cash with no drawer, even with drawer history', async () => {
        const { service } = makeDb({
          sessions: [CLOSED],
          settings: { cashDrawerRequired: false },
        });
        await expect(service.usesDrawers('r-1')).resolves.toBe(false);
        await expect(service.drawerStatus('r-1')).resolves.toEqual({
          open: false,
          required: false,
        });
      });

      it('history and an open drawer read as before', async () => {
        const { service } = makeDb({ sessions: [OPEN] });
        await expect(service.usesDrawers('r-1')).resolves.toBe(true);
        await expect(service.hasDrawerHistory('r-1')).resolves.toBe(true);
        await expect(service.drawerStatus('r-1')).resolves.toEqual({
          open: true,
          required: true,
        });
      });

      it('reads the rule in the caller transaction when given one', async () => {
        const { client, service } = makeDb();
        const tx = {
          business: { findUnique: jest.fn().mockResolvedValue(null) },
        };
        const spy = jest.spyOn(client.business, 'findUnique');
        await expect(service.usesDrawers('r-1', tx as never)).resolves.toBe(
          true,
        );
        expect(tx.business.findUnique).toHaveBeenCalledWith({
          where: { id: 'r-1' },
          select: { settings: true },
        });
        expect(spy).not.toHaveBeenCalled();
      });
    });

    it('requires a note at a difference of ₹100 or more (D6), not below', async () => {
      const { service, state } = makeDb({ sessions: [OPEN] });
      const err = await service
        .closeDrawer('r-1', 'u-ravi', { actualAmount: 1900 })
        .catch((e) => e);
      expect(err.getResponse()).toMatchObject({
        code: 'DRAWER_NOTE_REQUIRED',
        details: { threshold: 100, difference: -100 },
      });
      expect(state.sessions[0].status).toBe('open');

      const ok = await service.closeDrawer('r-1', 'u-ravi', {
        actualAmount: 1900.01,
      });
      expect(ok.session.difference).toBe(-99.99);
    });

    it('a blank note does not count as a note', async () => {
      const { service } = makeDb({ sessions: [OPEN] });
      await expect(
        codeOf(
          service.closeDrawer('r-1', 'u-ravi', {
            actualAmount: 2500,
            notes: '   ',
          }),
        ),
      ).resolves.toBe('DRAWER_NOTE_REQUIRED');
    });
  });

  describe('count validation (BE-FIN-23)', () => {
    const close = (
      service: CashDrawerService,
      denominations: Record<string, number>,
      actualAmount: number,
    ) =>
      codeOf(
        service.closeDrawer('r-1', 'u-ravi', {
          actualAmount,
          denominations,
          notes: 'x',
        }),
      );

    it('accepts a count that adds up, and stores it', async () => {
      const { service, state } = makeDb({ sessions: [OPEN] });
      await expect(
        close(
          service,
          { note_500: 3, note_200: 2, coin_10: 1, note_10: 1 },
          1920,
        ),
      ).resolves.toBe('resolved');
      expect(state.sessions[0].denominations).toEqual({
        note_500: 3,
        note_200: 2,
        coin_10: 1,
        note_10: 1,
      });
    });

    it.each([
      ['an unknown denomination', { note_2000: 1 }, 2000],
      ['a negative count', { note_500: -1 }, 0],
      ['a fractional count', { note_500: 1.5 }, 750],
      ['a sum that disagrees with the total', { note_500: 4 }, 1999],
    ])('rejects %s with DRAWER_COUNT_MISMATCH', async (_l, counts, total) => {
      const { service, state } = makeDb({ sessions: [OPEN] });
      await expect(close(service, counts, total)).resolves.toBe(
        'DRAWER_COUNT_MISMATCH',
      );
      expect(state.sessions[0].status).toBe('open');
    });

    it('a currency without a denomination set only closes with a total', async () => {
      const { service } = makeDb({ sessions: [OPEN], currency: 'JPY' });
      await expect(close(service, { note_500: 4 }, 2000)).resolves.toBe(
        'DRAWER_COUNT_MISMATCH',
      );
    });
  });

  it('session detail and history are tenant-scoped and carry totals', async () => {
    const { service } = makeDb({
      sessions: [OPEN, { ...OPEN, id: 'other', businessId: 'r-2' }],
    });
    await expect(service.getSessionById('r-2', OPEN.id)).rejects.toThrow(
      'not found',
    );
    const history = await service.getHistory('r-1');
    expect(history.total).toBe(1);
    expect(history.sessions[0].totals.expectedAmount).toBe(2000);
  });
});

describe('recordNoSale (manager "Open drawer", tauri-offline-brief §3.10)', () => {
  it('audits who opened the drawer, linked to the open session, and moves no money', async () => {
    const { state, service } = makeDb({ sessions: [OPEN] });
    const res = await service.recordNoSale('r-1', 'u-ravi', {
      reason: '  change for a 2000 note ',
      printerName: 'Counter',
    });
    expect(res.sessionId).toBe(OPEN.id);
    expect(new Date(res.recordedAt).toISOString()).toBe(res.recordedAt);
    expect(state.audit).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        userId: 'u-ravi',
        action: 'cash_drawer.no_sale',
        resource: 'cash_drawer',
        resourceId: OPEN.id,
        details: { reason: 'change for a 2000 note', printerName: 'Counter' },
      }),
    ]);
    const { session } = await service.getCurrentSession('r-1');
    expect(session?.movements).toHaveLength(0);
    expect(session?.expectedAmount).toBe(2000);
  });

  it('is recorded without an open session (another business never matches)', async () => {
    const { state, service } = makeDb({
      sessions: [{ ...OPEN, businessId: 'r-2' }],
    });
    const res = await service.recordNoSale('r-1', 'u-ravi', {});
    expect(res.sessionId).toBeNull();
    expect(state.audit[0]).toMatchObject({
      businessId: 'r-1',
      resourceId: null,
      details: { reason: null, printerName: null },
    });
  });
});
