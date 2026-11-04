/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma doubles */
import { Prisma } from '@prisma/client';
import { LedgerProjector } from './ledger-projector';
import { LedgerOpeningService } from './ledger-opening.service';

const B = 'b-1';
const D = (v: number | string) => new Prisma.Decimal(v);
const sqlOf = (q: any): string =>
  Array.isArray(q) ? q.join('?') : (q?.sql ?? String(q));

interface Opts {
  lockedThrough?: string | null;
  pending?: number;
  suspense?: string; // stock_adj.unsourced debit − credit
  adjustment?: string; // opening_balance debit − credit
  onHand?: string;
  existing?: any;
  customerOpenings?: Array<{ id: string; customerId: string; paid: string }>;
  customers?: string[];
}

/** Raw statements: the outbox count, the stock ledger and account balances. */
const rawDouble = (o: Opts) => (q: any) => {
  const sql = sqlOf(q);
  if (sql.includes('FROM accounting_outbox'))
    return Promise.resolve([{ pending: o.pending ?? 0, failing: 0 }]);
  if (sql.includes('FROM stock_transactions'))
    return Promise.resolve([{ v: o.onHand ?? '300000.00' }]);
  if (sql.includes('a.code =')) {
    return Promise.resolve([{ bal: accountBalance(o, q.values) }]);
  }
  return Promise.resolve([]);
};

const accountBalance = (o: Opts, values: unknown[]) =>
  values.includes('stock_adj.unsourced')
    ? (o.suspense ?? '-300000.00')
    : (o.adjustment ?? '80000.00');

function env(o: Opts = {}) {
  const log: string[] = [];
  const audits: any[] = [];
  let opening: any = o.existing ?? null;
  const openings = new Map(
    (o.customerOpenings ?? []).map((c) => [
      c.customerId,
      { ...c, amount: '0' },
    ]),
  );
  const tx: any = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(rawDouble(o)),
    ledgerPeriodLock: {
      findUnique: jest.fn(async () =>
        o.lockedThrough
          ? { lockedThrough: new Date(`${o.lockedThrough}T00:00:00.000Z`) }
          : null,
      ),
    },
    ledgerOpening: {
      findUnique: jest.fn(async () => opening),
      upsert: jest.fn(async ({ create, update }: any) => {
        opening = { id: 'op-1', version: 1, ...(opening ?? create), ...update };
        log.push(`opening:${opening.status ?? 'draft'}`);
        return { id: 'op-1', version: 2 };
      }),
    },
    customer: {
      findMany: jest.fn(async ({ where }: any) =>
        (where.id.in as string[])
          .filter((id) => (o.customers ?? ['c-1', 'c-2']).includes(id))
          .map((id) => ({ id, name: `Name ${id}` })),
      ),
    },
    customerOpeningBalance: {
      findMany: jest.fn(async () => [...openings.values()]),
      deleteMany: jest.fn(async ({ where }: any) => {
        const row = [...openings.values()].find((c) => c.id === where.id);
        if (!row || Number(row.paid) !== 0) return { count: 0 };
        log.push(`delete:${where.id}`);
        return { count: 1 };
      }),
      upsert: jest.fn(async ({ where, create }: any) => {
        log.push(
          `upsert:${where.businessId_customerId.customerId}:${create.amount}`,
        );
      }),
    },
    journalEntry: { count: jest.fn(async () => 0) },
    accountingOutbox: { count: jest.fn(async () => 0) },
    auditLog: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
  };
  const prisma: any = {
    ...tx,
    business: {
      findUnique: jest.fn(async () => ({
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        settings: {},
        address: {},
      })),
    },
    supplier: { findMany: jest.fn(async () => []) },
    user: { findUnique: jest.fn(async () => ({ name: 'Owner' })) },
    $transaction: jest.fn(async (cb: any) => cb(tx)),
  };
  return { service: new LedgerOpeningService(prisma), prisma, tx, log, audits };
}

const body = (over: Record<string, unknown> = {}) => ({
  goLiveDate: '2026-10-01',
  cash: 25000,
  bank: -10000,
  stockDeclared: 300000,
  capital: 100000,
  balancingTo: 'retained_earnings' as const,
  debtors: [
    { customerId: 'c-1', amount: 12000 },
    { customerId: 'c-2', amount: 3000.5 },
  ],
  ...over,
});
const owner = { userId: 'u-1', role: 'restaurant_owner' };
const manager = { userId: 'u-2', role: 'manager' };

describe('LedgerOpeningService (RX-45)', () => {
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

  it('posts: customers’ openings written, balancing figure stored, outbox touched, audited (ids only)', async () => {
    const e = env();
    await e.service.post(B, body(), owner);
    const data = e.tx.ledgerOpening.upsert.mock.calls[0][0].create;
    expect(data).toMatchObject({
      status: 'posted',
      stockSuspense: '300000.00',
      openingAdjustment: '80000.00',
      // 25000 − 10000 + 15000.50 + 300000 − 80000 − 100000
      balancingAmount: '150000.50',
      postedBy: 'u-1',
    });
    expect(e.log).toEqual(
      expect.arrayContaining(['upsert:c-1:12000.00', 'upsert:c-2:3000.50']),
    );
    const touch = e.tx.$executeRaw.mock.calls.find((c: any) =>
      sqlOf(c[0]).includes('accounting_outbox'),
    );
    expect(touch[0].values).toEqual(
      expect.arrayContaining([B, 'opening_balance']),
    );
    expect(e.audits[0]).toMatchObject({ action: 'ledger.opening_posted' });
    expect(JSON.stringify(e.audits[0].details)).not.toContain('Name');
  });

  it('only the owner posts; a manager may save a draft', async () => {
    const e = env();
    await expect(e.service.post(B, body(), manager)).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
    await e.service.saveDraft(B, body(), manager);
    expect(
      e.tx.ledgerOpening.upsert.mock.calls[0][0].create.status,
    ).toBeUndefined();
  });

  it('a posted opening is changed by posting again, never by a draft', async () => {
    const e = env({
      existing: {
        id: 'op-1',
        status: 'posted',
        goLiveDate: new Date('2026-10-01T00:00:00Z'),
      },
    });
    await expect(e.service.saveDraft(B, body(), manager)).rejects.toMatchObject(
      {
        response: {
          code: 'LEDGER_OPENING_INVALID',
          details: { reason: 'posted' },
        },
      },
    );
  });

  it('refuses while documents wait to post', async () => {
    await expect(
      env({ pending: 3 }).service.post(B, body(), owner),
    ).rejects.toMatchObject({
      response: { code: 'LEDGER_POSTING_PENDING' },
    });
  });

  it('stock value check: more than ₹1 off on-hand at WAC needs confirming', async () => {
    const e = env({ onHand: '299998.50' });
    await expect(e.service.post(B, body(), owner)).rejects.toMatchObject({
      response: {
        code: 'LEDGER_OPENING_STOCK_MISMATCH',
        details: { declared: 300000, onHand: 299998.5, difference: 1.5 },
      },
    });
    await e.service.post(B, body({ acceptStockDifference: true }), owner);
    expect(e.audits[0].details.stockDifferenceAccepted).toBe(true);
    await env({ onHand: '299999.50' }).service.post(B, body(), owner);
  });

  it('a go-live date in a closed month, or a posted one there, is refused (PERIOD_CLOSED)', async () => {
    await expect(
      env({ lockedThrough: '2026-10-01' }).service.post(B, body(), owner),
    ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
    const e = env({
      lockedThrough: '2026-09-30',
      existing: {
        id: 'op-1',
        status: 'posted',
        goLiveDate: new Date('2026-09-01T00:00:00Z'),
        version: 1,
      },
    });
    await expect(e.service.post(B, body(), owner)).rejects.toMatchObject({
      response: { code: 'PERIOD_CLOSED', details: { date: '2026-09-01' } },
    });
  });

  it('validation: future go-live, duplicate or foreign customer', async () => {
    await expect(
      env().service.post(B, body({ goLiveDate: '2026-11-01' }), owner),
    ).rejects.toMatchObject({
      response: {
        code: 'LEDGER_OPENING_INVALID',
        details: { reason: 'go_live_date' },
      },
    });
    await expect(
      env().service.post(
        B,
        body({
          debtors: [
            { customerId: 'c-1', amount: 1 },
            { customerId: 'c-1', amount: 2 },
          ],
        }),
        owner,
      ),
    ).rejects.toMatchObject({
      response: { details: { reason: 'duplicate', index: 1 } },
    });
    await expect(
      env({ customers: ['c-1'] }).service.post(B, body(), owner),
    ).rejects.toMatchObject({
      response: { details: { reason: 'customer', index: 1 } },
    });
  });

  it('a customer’s opening never drops below what receipts paid; a part-paid one can’t be removed', async () => {
    await expect(
      env({
        customerOpenings: [{ id: 'x', customerId: 'c-1', paid: '13000.00' }],
      }).service.post(B, body(), owner),
    ).rejects.toMatchObject({
      response: { code: 'LEDGER_OPENING_BELOW_PAID' },
    });
    await expect(
      env({
        customerOpenings: [{ id: 'x', customerId: 'c-9', paid: '1.00' }],
      }).service.post(B, body(), owner),
    ).rejects.toMatchObject({
      response: {
        code: 'LEDGER_OPENING_BELOW_PAID',
        details: { customerId: 'c-9' },
      },
    });
    const e = env({
      customerOpenings: [{ id: 'x', customerId: 'c-9', paid: '0' }],
    });
    await e.service.post(B, body(), owner);
    expect(e.log).toContain('delete:x');
  });

  it('race: the openings are locked first, and a row a receipt paid meanwhile is never deleted (409, not a vanished debt)', async () => {
    const e = env({
      customerOpenings: [{ id: 'x', customerId: 'c-9', paid: '0' }],
    });
    // Between the read and the delete a receipt raised `paid`: the
    // conditional delete matches nothing.
    e.tx.customerOpeningBalance.deleteMany = jest.fn(async () => ({
      count: 0,
    }));
    await expect(e.service.post(B, body(), owner)).rejects.toMatchObject({
      response: {
        code: 'LEDGER_OPENING_BELOW_PAID',
        details: { customerId: 'c-9' },
      },
    });
    expect(e.tx.customerOpeningBalance.deleteMany).toHaveBeenCalledWith({
      where: { id: 'x', businessId: B, paid: 0 },
    });
    const forUpdate = e.tx.$queryRaw.mock.calls.findIndex((c: any) =>
      sqlOf(c[0]).includes('FOR UPDATE'),
    );
    expect(forUpdate).toBeGreaterThanOrEqual(0);
    // The shared close lock is held through the post (assertOpen).
    expect(
      e.tx.$executeRaw.mock.calls.some((c: any) =>
        String(c[0]?.sql ?? '').includes('pg_advisory_xact_lock_shared'),
      ),
    ).toBe(true);
  });

  it('balancing on capital ignores the typed capital; a debit suspense is left alone', async () => {
    const e = env({ suspense: '50.00' });
    await e.service.post(
      B,
      body({ balancingTo: 'capital', stockDeclared: null }),
      owner,
    );
    const data = e.tx.ledgerOpening.upsert.mock.calls[0][0].create;
    expect(data.capital).toBe('0.00');
    expect(data.stockSuspense).toBe('0.00');
    expect(D(data.balancingAmount).toFixed(2)).toBe('-49999.50');
  });

  // CS-1 characterization: the wizard's response in every state.
  describe('get (response shape)', () => {
    it('with nothing saved', async () => {
      expect(await env().service.get(B)).toMatchSnapshot();
    });

    it('a draft, with a creditor and a closed month before go-live', async () => {
      const e = env({ lockedThrough: '2026-09-30' });
      e.prisma.supplier.findMany = jest.fn().mockResolvedValue([
        {
          id: 's-1',
          name: 'Mill',
          openingBalance: D('80000'),
          openingBalanceOn: new Date('2026-09-30T00:00:00Z'),
        },
        {
          id: 's-2',
          name: 'Dyer',
          openingBalance: D('-150.25'),
          openingBalanceOn: null,
        },
      ]);
      expect(await e.service.saveDraft(B, body(), manager)).toMatchSnapshot();
    });

    it('posted, balancing on capital, with part-paid posted openings', async () => {
      const e = env({
        customerOpenings: [
          { id: 'x', customerId: 'c-1', paid: '500.00' },
          { id: 'y', customerId: 'c-2', paid: '0' },
        ],
      });
      const res = await e.service.post(
        B,
        body({ balancingTo: 'capital', stockDeclared: null }),
        owner,
      );
      expect(res).toMatchSnapshot();
    });

    it('posted, not editable once a closed month covers go-live', async () => {
      const e = env();
      await e.service.post(B, body(), owner);
      e.tx.ledgerPeriodLock.findUnique = jest.fn().mockResolvedValue({
        lockedThrough: new Date('2026-10-31T00:00:00.000Z'),
      });
      e.prisma.ledgerPeriodLock = e.tx.ledgerPeriodLock;
      expect(await e.service.get(B)).toMatchSnapshot();
    });
  });
});

describe('LedgerOpeningService import (RX-16 customer balances)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-04T06:00:00.000Z') });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const draft = (debtors: Array<{ customerId: string; amount: string }>) => ({
    id: 'op-1',
    status: 'draft',
    currency: 'INR',
    goLiveDate: new Date('2026-10-01T00:00:00Z'),
    cash: D(25000),
    bank: D(-10000),
    stockDeclared: D(300000),
    capital: D(100000),
    balancingTo: 'retained_earnings',
    debtors,
  });

  it('no draft yet: a draft as on the import day, with the balances, audited as an import', async () => {
    const e = env();
    await e.service.importDebtors(B, [{ customerId: 'c-1', amount: 4500 }], '2026-11-01', manager);
    const call = e.tx.ledgerOpening.upsert.mock.calls[0][0];
    expect(call.create).toMatchObject({
      goLiveDate: new Date('2026-11-01T00:00:00.000Z'),
      cash: '0.00',
      debtors: [{ customerId: 'c-1', amount: '4500.00' }],
    });
    expect(e.audits[0]).toMatchObject({
      action: 'ledger.opening_saved',
      details: { goLiveDate: '2026-11-01', debtors: 1, source: 'import' },
    });
  });

  it('an existing draft keeps its go-live day and other figures; named customers replaced, 0 removes', async () => {
    const e = env({
      existing: draft([
        { customerId: 'c-1', amount: '12000.00' },
        { customerId: 'c-2', amount: '3000.50' },
      ]),
      customers: ['c-1', 'c-2', 'c-3'],
    });
    await e.service.importDebtors(
      B,
      [
        { customerId: 'c-1', amount: 0 },
        { customerId: 'c-3', amount: 700 },
      ],
      '2026-11-01',
      manager,
    );
    const data = e.tx.ledgerOpening.upsert.mock.calls[0][0].update;
    expect(data.goLiveDate).toEqual(new Date('2026-10-01T00:00:00.000Z'));
    expect(data).toMatchObject({ cash: '25000.00', bank: '-10000.00', capital: '100000.00' });
    expect(data.debtors).toEqual([
      { customerId: 'c-2', amount: '3000.50' },
      { customerId: 'c-3', amount: '700.00' },
    ]);
  });

  it('a posted opening is refused (the owner changes it in the wizard); nothing to import is a no-op', async () => {
    const e = env({ existing: { ...draft([]), status: 'posted' } });
    await expect(
      e.service.importDebtors(B, [{ customerId: 'c-1', amount: 10 }], '2026-11-01', manager),
    ).rejects.toMatchObject({ response: { details: { reason: 'posted' } } });
    await e.service.importDebtors(B, [], '2026-11-01', manager);
    expect(e.tx.ledgerOpening.upsert).not.toHaveBeenCalled();
  });

  it('importTarget: the draft status, go-live day and amounts by customer', async () => {
    const e = env({ existing: draft([{ customerId: 'c-1', amount: '12000.00' }]) });
    const t = await e.service.importTarget(B);
    expect(t).toEqual({
      status: 'draft',
      goLiveDate: '2026-10-01',
      debtors: new Map([['c-1', 12000]]),
    });
  });
});
