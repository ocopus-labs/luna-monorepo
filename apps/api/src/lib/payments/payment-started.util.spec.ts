import { NotFoundException } from '@nestjs/common';
import {
  clearPaymentStarted,
  markPaymentStarted,
  PAYMENT_IN_FLIGHT_MINUTES,
  gatewayPaymentInFlight,
} from './payment-started.util';
import { isPayableOrderPaymentStatus } from './payable-status.util';

type Row = {
  timestamps: Record<string, unknown>;
  status: string;
  paymentStatus: string;
  balanceDue: number;
};

/** One order row behind a lock; `$transaction` runs the callback inline. */
function db(row: Row | null, opts: { locked?: boolean } = {}) {
  const calls: string[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn(() => {
      calls.push('lock');
      return Promise.resolve(
        opts.locked === false || !row ? [] : [{ id: 'o-1' }],
      );
    }),
    order: {
      findFirst: jest.fn(() => {
        calls.push('read');
        return Promise.resolve(row ? structuredClone(row) : null);
      }),
      updateMany: jest.fn(({ data }: { data: { timestamps: object } }) => {
        calls.push('write');
        if (row) row.timestamps = data.timestamps as Record<string, unknown>;
        return Promise.resolve({ count: row ? 1 : 0 });
      }),
    },
  };
  const prisma = {
    $transaction: jest.fn(<T>(fn: (t: typeof tx) => Promise<T>) => fn(tx)),
  };
  return { prisma, tx, calls };
}

const openRow = (o: Partial<Row> = {}): Row => ({
  timestamps: { placedAt: '2026-10-28T09:00:00.000Z' },
  status: 'active',
  paymentStatus: 'pending',
  balanceDue: 450,
  ...o,
});

const NOW = new Date('2026-10-28T10:00:00.000Z');

const mark = (prisma: unknown, now: Date = NOW) =>
  markPaymentStarted(prisma as never, 'r-1', 'o-1', 'dodo', now);
const clear = (
  prisma: unknown,
  start: Parameters<typeof clearPaymentStarted>[1],
) => clearPaymentStarted(prisma as never, start);

describe('markPaymentStarted (CH-2b)', () => {
  it('stamps the start under the lock and returns it with a unique id', async () => {
    const row = openRow();
    const { prisma, calls } = db(row);
    const start = await mark(prisma);
    expect(start).toMatchObject({
      businessId: 'r-1',
      orderId: 'o-1',
      gateway: 'dodo',
      previous: {},
    });
    expect(typeof start.startId).toBe('string');
    expect(calls).toEqual(['lock', 'read', 'write']);
    expect(row.timestamps).toEqual({
      placedAt: '2026-10-28T09:00:00.000Z',
      paymentStartedAt: NOW.toISOString(),
      paymentStartedVia: 'dodo',
      paymentStartId: start.startId,
    });
  });

  it('two starts in the same millisecond still get different ids', async () => {
    const { prisma } = db(openRow());
    const a = await mark(prisma);
    const b = await mark(prisma);
    expect(a.startId).not.toBe(b.startId);
  });

  it.each(['paid', 'partially_refunded', 'refunded'])(
    'refuses a %s order (the shared payable-status rule)',
    async (paymentStatus) => {
      const { prisma } = db(openRow({ paymentStatus }));
      await expect(mark(prisma)).rejects.toThrow(
        'Nothing is due on this order',
      );
    },
  );

  it('the payable statuses are pending and partial only', () => {
    expect(
      ['pending', 'partial', 'paid', 'partially_refunded', 'refunded'].map(
        isPayableOrderPaymentStatus,
      ),
    ).toEqual([true, true, false, false, false]);
  });
});

describe('clearPaymentStarted (CH-2b)', () => {
  it('removes exactly the marks of that start, under the lock; other stamps stay', async () => {
    const row = openRow();
    const { prisma, calls } = db(row);
    const start = await mark(prisma);
    expect(gatewayPaymentInFlight(row.timestamps, NOW)).toBe(true);
    calls.length = 0;

    await expect(clear(prisma, start)).resolves.toBe(true);

    expect(calls).toEqual(['lock', 'read', 'write']);
    expect(row.timestamps).toEqual({ placedAt: '2026-10-28T09:00:00.000Z' });
    // The guest's cancel and the sweep are no longer held back.
    expect(gatewayPaymentInFlight(row.timestamps, NOW)).toBe(false);
  });

  it('an earlier Stripe start (3DS still open) keeps its guard when the Dodo start is undone', async () => {
    const stripeAt = new Date(NOW.getTime() - 60_000).toISOString();
    const row = openRow({
      timestamps: {
        placedAt: '2026-10-28T09:00:00.000Z',
        paymentStartedAt: stripeAt,
        paymentStartedVia: 'stripe',
      },
    });
    const { prisma } = db(row);
    const start = await mark(prisma);
    expect(start.previous).toEqual({
      paymentStartedAt: stripeAt,
      paymentStartedVia: 'stripe',
    });

    await expect(clear(prisma, start)).resolves.toBe(true);

    expect(row.timestamps).toEqual({
      placedAt: '2026-10-28T09:00:00.000Z',
      paymentStartedAt: stripeAt,
      paymentStartedVia: 'stripe',
    });
    expect(gatewayPaymentInFlight(row.timestamps, NOW)).toBe(true);
  });

  it('leaves a newer start (another tab, even in the same millisecond) alone', async () => {
    const row = openRow();
    const { prisma, tx } = db(row);
    const first = await mark(prisma);
    const second = await mark(prisma);
    tx.order.updateMany.mockClear();

    await expect(clear(prisma, first)).resolves.toBe(false);

    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(row.timestamps.paymentStartId).toBe(second.startId);
  });

  it('a gone order is a 404 from the lock, nothing written', async () => {
    const { prisma, tx } = db(null);
    const start = {
      businessId: 'r-1',
      orderId: 'o-1',
      gateway: 'dodo' as const,
      startId: 'x',
      previous: {},
    };
    await expect(clear(prisma, start)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('an expired mark is already not in flight (the clear is only earlier)', () => {
    const old = new Date(NOW.getTime() - PAYMENT_IN_FLIGHT_MINUTES * 60_000);
    expect(
      gatewayPaymentInFlight(
        { paymentStartedAt: old.toISOString(), paymentStartedVia: 'dodo' },
        NOW,
      ),
    ).toBe(false);
  });
});
