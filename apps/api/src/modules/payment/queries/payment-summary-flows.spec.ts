import { Prisma } from '@prisma/client';
import {
  NON_MONEY_PAYMENT_METHODS,
  RECEIVED_PAYMENT_STATUSES,
} from '@ocopus/domain';
import { foldPaymentSummary } from '../payment-summary';
import {
  channelOf,
  foldPaymentFlows,
  paymentFlowSql,
  paymentFlows,
  type PaymentFlowRow,
} from './payment-summary-flows';
import { getPaymentSummary } from './payment-summary-query';

/** UI-4d: where the period's money came from and how it was paid. */

const row = (o: Partial<PaymentFlowRow>): PaymentFlowRow => ({
  source: 'pos',
  type: 'counter',
  method: 'cash',
  unverified: false,
  count: 1,
  amount: '100.00',
  ...o,
});

const scope = {
  businessId: 'biz-1',
  window: {
    gte: new Date('2026-10-29T18:30:00Z'),
    lt: new Date('2026-10-30T18:30:00Z'),
  },
  currency: 'INR',
};

describe('channelOf', () => {
  it('names how the order came in before its type', () => {
    expect(channelOf('customer_qr', 'dine_in')).toBe('table_qr');
    expect(channelOf('online', 'takeaway')).toBe('online');
    expect(channelOf('aggregator', 'delivery')).toBe('apps');
    expect(channelOf('appointment', 'service')).toBe('appointment');
  });
  it('else the order type, and other for anything unknown', () => {
    expect(channelOf('pos', 'dine_in')).toBe('dine_in');
    expect(channelOf('pos', 'takeaway')).toBe('takeaway');
    expect(channelOf('pos', 'counter')).toBe('counter');
    expect(channelOf('pos', 'delivery')).toBe('delivery');
    expect(channelOf('pos', 'weird')).toBe('other');
    expect(channelOf(null, null)).toBe('other');
  });
});

describe('foldPaymentFlows', () => {
  it('groups by channel and method, biggest first, paise-exact', () => {
    const f = foldPaymentFlows([
      row({ method: 'cash', amount: '0.10', count: 1 }),
      row({ method: 'cash', amount: '0.20', count: 2 }),
      row({
        source: 'customer_qr',
        type: 'dine_in',
        method: 'upi',
        amount: '450.50',
        count: 3,
      }),
      row({ method: 'card', amount: new Prisma.Decimal('99.99') }),
    ]);
    expect(f.byChannel).toEqual([
      {
        channel: 'table_qr',
        method: 'upi',
        count: 3,
        amount: 450.5,
        toVerify: 0,
      },
      {
        channel: 'counter',
        method: 'card',
        count: 1,
        amount: 99.99,
        toVerify: 0,
      },
      // 0.1 + 0.2 summed in paise: exactly 0.3
      {
        channel: 'counter',
        method: 'cash',
        count: 3,
        amount: 0.3,
        toVerify: 0,
      },
    ]);
    expect(f.toVerify).toEqual({ count: 0, amount: 0 });
  });

  it('keeps UPI still to verify inside the money and says how much', () => {
    const f = foldPaymentFlows([
      row({ method: 'upi', unverified: false, amount: '200', count: 2 }),
      row({ method: 'upi', unverified: true, amount: '150', count: 1 }),
    ]);
    expect(f.byChannel).toEqual([
      {
        channel: 'counter',
        method: 'upi',
        count: 3,
        amount: 350,
        toVerify: 150,
      },
    ]);
    expect(f.toVerify).toEqual({ count: 1, amount: 150 });
  });

  it('never counts money that did not move (return credit, on account)', () => {
    const f = foldPaymentFlows([
      row({ method: 'on_account', amount: '500' }),
      row({ method: 'return_credit', amount: '80' }),
      row({ method: 'cash', amount: '20' }),
    ]);
    expect(f.byChannel.map((c) => c.method)).toEqual(['cash']);
  });

  it('puts methods it does not know under other', () => {
    const f = foldPaymentFlows([row({ method: 'dodo', amount: '10' })]);
    expect(f.byChannel[0]).toMatchObject({ method: 'other', amount: 10 });
  });

  it('no rows: nothing to draw', () => {
    expect(foldPaymentFlows([])).toEqual({
      byChannel: [],
      toVerify: { count: 0, amount: 0 },
    });
  });
});

describe('paymentFlowSql', () => {
  const sql = paymentFlowSql(scope);
  it('is scoped to the business on both tables and to the window and currency', () => {
    expect(sql.sql).toContain('p.business_id = ?');
    expect(sql.sql).toContain('o.business_id = p.business_id');
    expect(sql.sql).toContain('p.created_at >= ? AND p.created_at < ?');
    expect(sql.sql).toContain('p.currency = ?');
    expect(sql.sql).toContain('p.deleted_at IS NULL');
    expect(sql.values.slice(0, 4)).toEqual([
      'biz-1',
      scope.window.gte,
      scope.window.lt,
      'INR',
    ]);
  });
  it('counts money received only, never a UPI marked not received', () => {
    expect(sql.sql).toContain("p.verification IS DISTINCT FROM 'disputed'");
    expect(sql.values).toEqual(
      expect.arrayContaining([
        'completed',
        'partially_refunded',
        'refunded',
        'on_account',
        'return_credit',
      ]),
    );
    expect(sql.values).not.toContain('pending');
    expect(sql.values).not.toContain('failed');
  });
});

describe('paymentFlows / getPaymentSummary wiring', () => {
  it('runs the statement once and folds it', async () => {
    const queryRaw = jest.fn().mockResolvedValue([
      row({
        source: 'online',
        type: 'takeaway',
        method: 'upi',
        unverified: true,
        amount: '75',
      }),
    ]);
    const f = await paymentFlows(
      { prisma: { $queryRaw: queryRaw } } as never,
      scope,
    );
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(f.byChannel).toEqual([
      { channel: 'online', method: 'upi', count: 1, amount: 75, toVerify: 75 },
    ]);
  });

  it('the summary carries byChannel and toVerify beside the cash-basis figures', async () => {
    const prisma = {
      business: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
      },
      payment: {
        groupBy: jest.fn().mockResolvedValue([
          {
            method: 'upi',
            status: 'completed',
            _count: { _all: 2 },
            _sum: { amount: '300', tipAmount: '0' },
          },
        ]),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: { _all: 0 }, _sum: { amount: null } }),
      },
      refund: {
        groupBy: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          row({ method: 'upi', amount: '200', count: 1 }),
          row({ method: 'upi', unverified: true, amount: '100', count: 1 }),
        ]),
    };
    const { summary } = await getPaymentSummary(
      { prisma, refundFigures: jest.fn() } as never,
      'biz-1',
      { from: '2026-10-30', to: '2026-10-30' },
    );
    expect(summary.grossAmount).toBe(300);
    expect(summary.byChannel).toEqual([
      {
        channel: 'counter',
        method: 'upi',
        count: 2,
        amount: 300,
        toVerify: 100,
      },
    ]);
    expect(summary.toVerify).toEqual({ count: 1, amount: 100 });
    // The statement is for this business, in its currency.
    const q = (prisma.$queryRaw.mock.calls as Prisma.Sql[][])[0][0];
    expect(q.values[0]).toBe('biz-1');
    expect(q.values[3]).toBe('INR');
  });
});

describe('the channel split adds up to gross (one rule, two queries)', () => {
  // The flow statement's WHERE (paymentFlowSql), in code: received statuses,
  // money methods only, disputed UPI out. Same window and currency as gross.
  const flowFilter = (p: Pay) =>
    (RECEIVED_PAYMENT_STATUSES as readonly string[]).includes(p.status) &&
    !(NON_MONEY_PAYMENT_METHODS as readonly string[]).includes(p.method) &&
    p.verification !== 'disputed';
  type Pay = {
    method: string;
    status: string;
    verification: string | null;
    amount: number;
  };
  const mix: Pay[] = [
    { method: 'cash', status: 'completed', verification: null, amount: 120.5 },
    {
      method: 'upi',
      status: 'completed',
      verification: 'unverified',
      amount: 80,
    },
    {
      method: 'upi',
      status: 'completed',
      verification: 'verified',
      amount: 40.25,
    },
    {
      method: 'upi',
      status: 'completed',
      verification: 'disputed',
      amount: 999,
    },
    { method: 'card', status: 'refunded', verification: null, amount: 60 },
    {
      method: 'card',
      status: 'partially_refunded',
      verification: null,
      amount: 30,
    },
    { method: 'card', status: 'pending', verification: null, amount: 70 },
    { method: 'cash', status: 'failed', verification: null, amount: 15 },
    {
      method: 'on_account',
      status: 'completed',
      verification: null,
      amount: 500,
    },
    {
      method: 'return_credit',
      status: 'completed',
      verification: null,
      amount: 45,
    },
    {
      method: 'store_credit',
      status: 'completed',
      verification: null,
      amount: 25,
    },
  ];

  it('sum(byChannel) = gross, count = settled, toVerify within gross', () => {
    // Gross: the summary's own fold over the groups (disputed already out in SQL).
    const groups = new Map<
      string,
      { method: string; status: string; count: number; minor: number }
    >();
    for (const p of mix.filter((x) => x.verification !== 'disputed')) {
      const k = `${p.method}|${p.status}`;
      const g = groups.get(k) ?? {
        method: p.method,
        status: p.status,
        count: 0,
        minor: 0,
      };
      g.count += 1;
      g.minor += Math.round(p.amount * 100);
      groups.set(k, g);
    }
    const summary = foldPaymentSummary({
      from: '2026-10-30',
      to: '2026-10-30',
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      asOf: '2026-10-30T12:00:00Z',
      payments: [...groups.values()].map((g) => ({
        method: g.method,
        status: g.status,
        count: g.count,
        amountMinor: g.minor,
        tipsMinor: 0,
      })),
      refunds: [],
      selfReport: { count: 0, amountMinor: 0 },
      pendingRefundMinor: 0,
    });
    // Flows: the statement's filter, then its fold.
    const flows = foldPaymentFlows(
      mix.filter(flowFilter).map((p) =>
        row({
          method: p.method,
          unverified: p.method === 'upi' && p.verification === 'unverified',
          amount: p.amount.toFixed(2),
          count: 1,
        }),
      ),
    );
    const sumAmount = flows.byChannel.reduce(
      (a, c) => a + Math.round(c.amount * 100),
      0,
    );
    const sumCount = flows.byChannel.reduce((a, c) => a + c.count, 0);
    expect(sumAmount).toBe(Math.round(summary.grossAmount * 100));
    expect(sumCount).toBe(summary.settledCount);
    expect(flows.toVerify).toEqual({ count: 1, amount: 80 });
    expect(flows.toVerify.amount).toBeLessThanOrEqual(summary.grossAmount);
  });

  it('the statement carries exactly that filter', () => {
    const sql = paymentFlowSql(scope);
    for (const s of RECEIVED_PAYMENT_STATUSES) expect(sql.values).toContain(s);
    for (const m of NON_MONEY_PAYMENT_METHODS) expect(sql.values).toContain(m);
    expect(sql.sql).toContain("p.verification IS DISTINCT FROM 'disputed'");
    expect(sql.sql).toContain(
      "(p.method = 'upi' AND p.verification IS NOT DISTINCT FROM 'unverified')",
    );
  });
});
