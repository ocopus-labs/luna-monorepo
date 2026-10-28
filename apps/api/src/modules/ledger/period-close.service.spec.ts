/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma doubles */
import { Prisma } from '@prisma/client';
import { LedgerProjector } from './ledger-projector';
import {
  defaultCloseMonth,
  monthEnd,
  monthsBetween,
  PeriodCloseService,
} from './period-close.service';

const B = 'b-1';
const sqlOf = (q: any): string =>
  Array.isArray(q) ? q.join('?') : (q?.sql ?? String(q));

interface Opts {
  lockedThrough?: string | null;
  pending?: number;
  failing?: number;
  unbalanced?: boolean;
  inventory?: string;
  stockLedger?: string;
  gst?: boolean;
  generated?: Array<{ action: string; from: string }>;
}

type RawFixture = [(sql: string, q: any) => boolean, () => unknown[]];

/** Raw statements' rows, first match wins (else a zero balance). */
const rawFixtures = (o: Opts): RawFixture[] => [
  [
    (sql) => sql.includes('FROM accounting_outbox'),
    () => [{ pending: o.pending ?? 0, failing: o.failing ?? 0 }],
  ],
  [
    (sql) => sql.includes('GROUP BY e.currency'),
    () => [
      {
        currency: 'INR',
        debit: '100.00',
        credit: o.unbalanced ? '90.00' : '100.00',
      },
    ],
  ],
  [
    (sql, q) => sql.includes('a.code = ') && q.values?.includes('inventory'),
    () => [{ bal: o.inventory ?? '500.00' }],
  ],
  [
    (sql) => sql.includes('FROM stock_transactions'),
    () => [{ v: o.stockLedger ?? '500.00' }],
  ],
  [(sql) => sql.includes('GROUP BY unit_key'), () => []],
  [(sql) => sql.includes('FROM audit_logs'), () => o.generated ?? []],
  [(sql) => sql.includes('set_config'), () => [{ on: 'on' }]],
];

/** The business row: books settings, or the tax settings (GST registered when `o.gst`). */
const businessDouble = (o: Opts) => ({
  findUnique: jest.fn(async ({ select }: any) =>
    select.timezone
      ? {
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          settings: {},
          address: {},
        }
      : {
          settings: o.gst
            ? {
                tax: {
                  enabled: true,
                  regime: 'gst_india',
                  registrationNumber: '27AAAAA0000A1Z5',
                },
              }
            : {},
        },
  ),
});

function env(o: Opts = {}) {
  const log: string[] = [];
  let lock = o.lockedThrough ?? null;
  const closes: any[] = [];
  const audits: any[] = [];
  const raw = (q: any) => {
    const sql = sqlOf(q);
    if (sql.includes('set_config')) log.push('reopen-flag');
    const hit = rawFixtures(o).find(([matches]) => matches(sql, q));
    return Promise.resolve(hit ? hit[1]() : [{ bal: '0' }]);
  };
  const tx: any = {
    $executeRaw: jest.fn((q: any) => {
      log.push(sqlOf(q).includes('advisory') ? 'lock' : 'exec');
      return Promise.resolve(1);
    }),
    $queryRaw: jest.fn(raw),
    ledgerPeriodLock: {
      findUnique: jest.fn(async () =>
        lock ? { lockedThrough: new Date(`${lock}T00:00:00.000Z`) } : null,
      ),
      upsert: jest.fn(async ({ update }: any) => {
        lock = update.lockedThrough.toISOString().slice(0, 10);
        log.push(`lock->${lock}`);
      }),
      update: jest.fn(async ({ data }: any) => {
        lock = data.lockedThrough.toISOString().slice(0, 10);
        log.push(`lock->${lock}`);
      }),
    },
    ledgerPeriodClose: {
      create: jest.fn(async ({ data }: any) => closes.push(data)),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    auditLog: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
  };
  const prisma: any = {
    ...tx,
    business: businessDouble(o),
    ledgerPeriodClose: {
      ...tx.ledgerPeriodClose,
      findMany: jest.fn(async () => []),
    },
    user: { findMany: jest.fn(async () => []) },
    journalEntry: { findFirst: jest.fn(async () => null) },
    $transaction: jest.fn(async (cb: any) => cb(tx)),
  };
  return {
    service: new PeriodCloseService(prisma),
    prisma,
    tx,
    log,
    closes,
    audits,
    lock: () => lock,
  };
}

const actor = { userId: 'u-owner' };

describe('PeriodCloseService (RX-45)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-27T06:00:00.000Z') });
    jest
      .spyOn(LedgerProjector.prototype, 'drain')
      .mockResolvedValue({ units: 0, posted: 0, reversed: 0, failed: 0 });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('month helpers', () => {
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthsBetween('2026-11', '2027-02')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ]);
    expect(defaultCloseMonth(null, '2026-10-27')).toBe('2026-09');
    expect(defaultCloseMonth('2026-08-31', '2026-10-27')).toBe('2026-09');
    expect(defaultCloseMonth('2026-08-15', '2026-10-27')).toBe('2026-08');
  });

  it('closes a month: lock to its last day, a close row with the checklist, two audit rows', async () => {
    const e = env({ lockedThrough: '2026-08-31' });
    const out = await e.service.close(B, { month: '2026-09' }, actor);
    expect(e.lock()).toBe('2026-09-30');
    expect(e.closes[0]).toMatchObject({
      businessId: B,
      month: '2026-09',
      closedBy: 'u-owner',
    });
    expect(e.closes[0].checklist.from).toBe('2026-09-01');
    expect(e.audits.map((a) => a.action)).toEqual([
      'ledger.period_locked',
      'ledger.period_closed',
    ]);
    expect(e.audits[0].details).toEqual({
      lockedThrough: '2026-09-30',
      previous: '2026-08-31',
    });
    expect(out.closable).toBe(false);
  });

  it('a document queued while the checklist ran blocks the close inside its lock (nothing written)', async () => {
    const e = env({ lockedThrough: '2026-08-31' });
    let calls = 0;
    const raw = e.tx.$queryRaw.getMockImplementation();
    e.tx.$queryRaw.mockImplementation((q: any) => {
      if (sqlOf(q).includes('FROM accounting_outbox') && ++calls > 1)
        return Promise.resolve([{ pending: 1, failing: 0 }]);
      return raw(q);
    });
    await expect(
      e.service.close(B, { month: '2026-09' }, actor),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_CLOSE_BLOCKED',
        details: { blocking: ['outbox'] },
      },
    });
    expect(e.log[0]).toBe('lock');
    expect(e.tx.ledgerPeriodLock.upsert).not.toHaveBeenCalled();
    expect(e.closes).toHaveLength(0);
  });

  it('refuses a month not ended or already closed (400 PERIOD_CLOSE_INVALID)', async () => {
    await expect(
      env().service.close(B, { month: '2026-10' }, actor),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_CLOSE_INVALID',
        details: { reason: 'not_ended' },
      },
    });
    await expect(
      env({ lockedThrough: '2026-09-30' }).service.close(
        B,
        { month: '2026-09' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { code: 'PERIOD_CLOSE_INVALID', details: { reason: 'closed' } },
    });
  });

  it('blocks while documents wait to post, the TB is off or stock ≠ the stock ledger; nothing written', async () => {
    for (const o of [
      { pending: 2 },
      { failing: 1 },
      { unbalanced: true },
      { inventory: '499.00' },
    ]) {
      const e = env(o);
      await expect(
        e.service.close(B, { month: '2026-09' }, actor),
      ).rejects.toMatchObject({
        response: { code: 'PERIOD_CLOSE_BLOCKED' },
      });
      expect(e.tx.ledgerPeriodLock.upsert).not.toHaveBeenCalled();
      expect(e.closes).toHaveLength(0);
    }
  });

  it('GST returns not generated: a warning that needs confirming; confirmed is recorded', async () => {
    const e = env({
      gst: true,
      generated: [{ action: 'finance.gstr1.export', from: '2026-09-01' }],
    });
    const list = await e.service.checklist(B, '2026-09');
    const gst = list.checks.find((c) => c.key === 'gst_returns')!;
    expect(gst).toMatchObject({
      status: 'warning',
      missing: ['2026-09:gstr3b'],
    });
    expect(list.canClose).toBe(true);
    await expect(
      e.service.close(B, { month: '2026-09' }, actor),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_CLOSE_BLOCKED',
        details: { blocking: ['gst_returns'] },
      },
    });
    await e.service.close(
      B,
      { month: '2026-09', confirmGstMissing: true },
      actor,
    );
    expect(e.closes[0].checklist.gstConfirmed).toBe(true);
    // Not registered: not applicable.
    const plain = await env().service.checklist(B, '2026-09');
    expect(plain.checks.find((c) => c.key === 'gst_returns')!.status).toBe(
      'not_applicable',
    );
  });

  it('reopen: owner path only (the trigger flag), lock back to the day before, reason scrubbed and audited', async () => {
    const e = env({ lockedThrough: '2026-09-30' });
    await e.service.reopen(
      B,
      { month: '2026-09', reason: 'Late supplier bill, call 9876543210' },
      actor,
    );
    expect(e.log.indexOf('reopen-flag')).toBeLessThan(
      e.log.indexOf('lock->2026-08-31'),
    );
    expect(e.lock()).toBe('2026-08-31');
    const reopened = e.audits.find(
      (a) => a.action === 'ledger.period_reopened',
    );
    expect(reopened.details.reason).not.toContain('9876543210');
    expect(reopened.details).toMatchObject({
      month: '2026-09',
      lockedThrough: '2026-08-31',
      previous: '2026-09-30',
    });
    expect(e.tx.ledgerPeriodClose.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: B, status: 'closed', month: { gte: '2026-09' } },
      }),
    );
  });

  it('reopen refuses an open month or a short reason (400 PERIOD_REOPEN_INVALID)', async () => {
    await expect(
      env({ lockedThrough: '2026-08-31' }).service.reopen(
        B,
        { month: '2026-09', reason: 'Late supplier bill' },
        actor,
      ),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_REOPEN_INVALID' } });
    await expect(
      env({ lockedThrough: '2026-09-30' }).service.reopen(
        B,
        { month: '2026-09', reason: 'short' },
        actor,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PERIOD_REOPEN_INVALID',
        details: { reason: 'reason' },
      },
    });
  });

  it('every statement is scoped by the business', async () => {
    const e = env({ lockedThrough: '2026-08-31', gst: true });
    await e.service.checklist(B, '2026-09');
    for (const call of e.prisma.$queryRaw.mock.calls) {
      const q = call[0] as Prisma.Sql;
      expect(q.values).toContain(B);
    }
  });
});
