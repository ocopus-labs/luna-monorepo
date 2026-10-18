import {
  deriveOrderPaymentState,
  grossSettled,
  invoicedAtStamp,
  netSettled,
  overpaymentPortionOfRefund,
  recomputeOrderPaymentState,
  supplyTimeFrom,
} from './order-payment-state.util';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';

/**
 * The shared derivation behind every order balance writer (item #5) and the
 * product rule "a refund never re-opens a balance".
 */

const pay = (amount: number, extra: Record<string, unknown> = {}) => ({
  status: 'completed',
  amount,
  refunds: [] as Array<Record<string, unknown>>,
  ...extra,
});

describe('deriveOrderPaymentState', () => {
  it('nothing paid → pending with the full balance', () => {
    expect(deriveOrderPaymentState(100, [])).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 100,
      excess: 0,
    });
  });

  it('a zero-total order with nothing paid is paid (nothing to collect)', () => {
    expect(deriveOrderPaymentState(0, [])).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
  });

  it('a partial refund on a paid order keeps the balance at 0 → partially_refunded', () => {
    const state = deriveOrderPaymentState(100, [
      pay(100, { status: 'partially_refunded', refunds: [{ amount: 30 }] }),
    ]);
    expect(state).toMatchObject({
      paymentStatus: 'partially_refunded',
      balanceDue: 0,
      grossPaid: 100,
      netPaid: 70,
      refunded: 30,
    });
  });

  it('a full refund → refunded, balance still 0', () => {
    const state = deriveOrderPaymentState(100, [
      pay(100, { status: 'refunded', refunds: [{ amount: 100 }] }),
    ]);
    expect(state).toMatchObject({
      paymentStatus: 'refunded',
      balanceDue: 0,
      netPaid: 0,
    });
  });

  it('refunding a flagged gateway surplus keeps the order paid', () => {
    const state = deriveOrderPaymentState(100, [
      pay(130, {
        status: 'partially_refunded',
        refunds: [{ amount: 30 }],
        settlementInfo: { excessAmount: 30, refundRequired: false },
      }),
    ]);
    expect(state).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
      netPaid: 100,
      excess: 0,
    });
  });

  it('a not-fully-paid order plus a refund keeps its balance from gross', () => {
    // 60 of 100 paid, 20 refunded: still 40 due (not 60), status partial.
    const state = deriveOrderPaymentState(100, [
      pay(60, { status: 'partially_refunded', refunds: [{ amount: 20 }] }),
    ]);
    expect(state).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 40,
      netPaid: 40,
    });
  });

  it('a total that dropped below what is held reports the excess owed', () => {
    const state = deriveOrderPaymentState(80, [pay(100)]);
    expect(state).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
      excess: 20,
    });
  });

  it('refunding that order-level overpayment leaves the order exactly paid, and re-bills items added later', () => {
    const refunded = pay(100, {
      status: 'partially_refunded',
      refunds: [{ amount: 20, overpaymentAmount: 20 }],
    });
    expect(deriveOrderPaymentState(80, [refunded])).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
      excess: 0,
    });
    // Items worth 50 added back: 80 net held of 130 → 50 due.
    expect(deriveOrderPaymentState(130, [refunded])).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 50,
    });
  });

  it('ignores pending, cancelled and deleted rows', () => {
    const state = deriveOrderPaymentState(100, [
      pay(100, { status: 'pending' }),
      pay(100, { status: 'cancelled' }),
      pay(100, { deletedAt: new Date() }),
    ]);
    expect(state).toMatchObject({ paymentStatus: 'pending', balanceDue: 100 });
  });

  it('gross and net', () => {
    const payments = [
      pay(100, { status: 'partially_refunded', refunds: [{ amount: 10 }] }),
      pay(50),
    ];
    expect(grossSettled(payments)).toBe(150);
    expect(netSettled(payments)).toBe(140);
  });
});

describe('overpaymentPortionOfRefund', () => {
  it('consumes a flagged surplus first, then the order excess, then nothing', () => {
    const p = pay(130, { settlementInfo: { excessAmount: 30 } });
    expect(overpaymentPortionOfRefund(p, 30, 50)).toBe(0); // all surplus
    expect(overpaymentPortionOfRefund(p, 50, 10)).toBe(10); // 30 surplus + 10 order + 10 goodwill
    expect(overpaymentPortionOfRefund(pay(100), 40, 0)).toBe(0); // goodwill
  });
});

describe('recomputeOrderPaymentState (writer)', () => {
  it('writes balance + status from payments and the given pricing, tenant-scoped', async () => {
    const db = createFakeMoneyDb({
      orders: [
        {
          id: 'o-1',
          restaurantId: 'r-1',
          paymentStatus: 'paid',
          balanceDue: 0,
          pricing: { total: 100 },
        },
      ],
      payments: [
        {
          id: 'p-1',
          restaurantId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
        },
        // Another tenant's row on the same order id must not count.
        {
          id: 'p-x',
          restaurantId: 'r-2',
          orderId: 'o-1',
          amount: 500,
          status: 'completed',
        },
      ],
    });

    const state = await recomputeOrderPaymentState(db.client, {
      id: 'o-1',
      restaurantId: 'r-1',
      pricing: { total: 160 },
    });

    expect(state).toMatchObject({ paymentStatus: 'partial', balanceDue: 60 });
    expect(db.orders[0]).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 60,
    });
  });
});

describe('invoicedAt (D10, BE-FIN-20)', () => {
  const at = new Date('2026-10-31T18:40:00Z');

  it('is stamped the first time an order is settled, and never moved', () => {
    expect(invoicedAtStamp('paid', { invoicedAt: null }, at)).toEqual({
      invoicedAt: at,
    });
    expect(
      invoicedAtStamp('paid', { invoicedAt: new Date('2026-10-01') }, at),
    ).toEqual({});
    // A later refund keeps the original invoice date.
    expect(
      invoicedAtStamp(
        'partially_refunded',
        { invoicedAt: new Date('2026-10-01') },
        at,
      ),
    ).toEqual({});
    expect(invoicedAtStamp('partial', { invoicedAt: null }, at)).toEqual({});
    expect(invoicedAtStamp('pending', { invoicedAt: null }, at)).toEqual({});
  });

  it('the recompute writer stamps an order that becomes settled', async () => {
    const db = createFakeMoneyDb({
      orders: [
        {
          id: 'o-1',
          restaurantId: 'r-1',
          paymentStatus: 'partial',
          balanceDue: 60,
          invoicedAt: null,
          pricing: { total: 160 },
        },
      ],
      payments: [
        {
          id: 'p-1',
          restaurantId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
        },
      ],
    });
    // An item is cancelled: the order total drops to what is already paid.
    await recomputeOrderPaymentState(db.client, {
      id: 'o-1',
      restaurantId: 'r-1',
      pricing: { total: 100 },
      invoicedAt: null,
    });
    expect(db.orders[0].paymentStatus).toBe('paid');
    expect(db.orders[0].invoicedAt).toBeInstanceOf(Date);
  });

  it('a partial read (no invoicedAt key) still stamps an order never invoiced, and leaves a stamped one', async () => {
    const stamped = new Date('2026-10-01T06:00:00Z');
    const db = createFakeMoneyDb({
      orders: [
        {
          id: 'o-1',
          restaurantId: 'r-1',
          paymentStatus: 'partial',
          balanceDue: 60,
          invoicedAt: null,
          pricing: { total: 160 },
        },
        {
          id: 'o-2',
          restaurantId: 'r-1',
          paymentStatus: 'partial',
          balanceDue: 60,
          invoicedAt: stamped,
          pricing: { total: 160 },
        },
      ],
      payments: ['o-1', 'o-2'].map((orderId) => ({
        id: `p-${orderId}`,
        restaurantId: 'r-1',
        orderId,
        amount: 100,
        status: 'completed',
      })),
    });
    for (const id of ['o-1', 'o-2']) {
      await recomputeOrderPaymentState(db.client, {
        id,
        restaurantId: 'r-1',
        pricing: { total: 100 },
      });
    }
    expect(db.orders[0].paymentStatus).toBe('paid');
    expect(db.orders[0].invoicedAt).toBeInstanceOf(Date);
    expect(db.orders[1].invoicedAt).toBe(stamped);
  });
});

describe('recomputeOrderPaymentState marks the rollup (BE-ANA-10)', () => {
  const order = { id: 'o-1', restaurantId: 'r-1', pricing: { total: 100 } };
  const tx = (exec: jest.Mock) => ({
    payment: { findMany: jest.fn().mockResolvedValue([]) },
    order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $executeRaw: exec,
  });

  it('appends the order’s sales days in the same transaction, under a savepoint', async () => {
    const exec = jest.fn((q: { text: string; values: unknown[] }) =>
      Promise.resolve(q.values.length),
    );
    await recomputeOrderPaymentState(tx(exec), order);
    const calls = exec.mock.calls;
    const texts = calls.map(([q]) => q.text);
    expect(texts[0]).toContain('SAVEPOINT sales_rollup_mark');
    expect(texts[1]).toContain('INSERT INTO sales_daily_events');
    expect(calls[1][0].values).toEqual(expect.arrayContaining(['o-1', 'r-1']));
    expect(texts[2]).toContain('RELEASE SAVEPOINT sales_rollup_mark');
  });

  it('a failing marker rolls back to the savepoint and never fails the payment', async () => {
    const exec = jest
      .fn()
      .mockResolvedValueOnce(0) // SAVEPOINT
      .mockRejectedValueOnce(
        new Error('relation "sales_daily_events" does not exist'),
      )
      .mockResolvedValue(0); // ROLLBACK TO SAVEPOINT
    await expect(
      recomputeOrderPaymentState(tx(exec) as never, order),
    ).resolves.toMatchObject({ paymentStatus: 'pending', balanceDue: 100 });
    const calls = exec.mock.calls as Array<[{ text: string }]>;
    expect(calls[2][0].text).toContain(
      'ROLLBACK TO SAVEPOINT sales_rollup_mark',
    );
  });
});

describe('supplyTimeFrom (OFF-05a, CGST s.13(2)(a))', () => {
  const invoicedAt = new Date('2026-11-01T06:00:00Z');
  const at = (iso: string) => new Date(iso);

  it('the earliest received offline payment before the invoice is the time of supply', () => {
    expect(
      supplyTimeFrom(
        [
          { status: 'completed', clientCapturedAt: at('2026-10-31T17:00:00Z') },
          { status: 'completed', clientCapturedAt: at('2026-10-31T16:00:00Z') },
          { status: 'completed', clientCapturedAt: null },
        ],
        invoicedAt,
      )?.toISOString(),
    ).toBe('2026-10-31T16:00:00.000Z');
  });

  it('online payments only, or none earlier than the invoice: the invoice date (null)', () => {
    expect(
      supplyTimeFrom(
        [{ status: 'completed', clientCapturedAt: null }],
        invoicedAt,
      ),
    ).toBeNull();
    expect(
      supplyTimeFrom(
        [{ status: 'completed', clientCapturedAt: invoicedAt }],
        invoicedAt,
      ),
    ).toBeNull();
    expect(supplyTimeFrom([], invoicedAt)).toBeNull();
  });

  it('a failed, pending or deleted payment never dates the supply', () => {
    const early = at('2026-10-20T10:00:00Z');
    expect(
      supplyTimeFrom(
        [
          { status: 'failed', clientCapturedAt: early },
          { status: 'pending', clientCapturedAt: early },
          { status: 'completed', clientCapturedAt: early, deletedAt: early },
        ],
        invoicedAt,
      ),
    ).toBeNull();
  });
});
