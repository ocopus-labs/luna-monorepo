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

describe('markPaymentStarted (CH-2b)', () => {
  it('stamps the start under the lock and returns the stamp', async () => {
    const row = openRow();
    const { prisma, calls } = db(row);
    const at = await markPaymentStarted(
      prisma as never,
      'r-1',
      'o-1',
      'dodo',
      NOW,
    );
    expect(at).toBe(NOW.toISOString());
    expect(calls).toEqual(['lock', 'read', 'write']);
    expect(row.timestamps).toEqual({
      placedAt: '2026-10-28T09:00:00.000Z',
      paymentStartedAt: NOW.toISOString(),
      paymentStartedVia: 'dodo',
    });
  });

  it.each(['paid', 'partially_refunded', 'refunded'])(
    'refuses a %s order (the shared payable-status rule)',
    async (paymentStatus) => {
      const { prisma } = db(openRow({ paymentStatus }));
      await expect(
        markPaymentStarted(prisma as never, 'r-1', 'o-1', 'dodo', NOW),
      ).rejects.toThrow('Nothing is due on this order');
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
  const start = {
    businessId: 'r-1',
    orderId: 'o-1',
    gateway: 'dodo' as const,
    startedAt: NOW.toISOString(),
  };

  it('removes exactly the marks of that start, under the lock; other stamps stay', async () => {
    const row = openRow();
    const { prisma, calls } = db(row);
    await markPaymentStarted(prisma as never, 'r-1', 'o-1', 'dodo', NOW);
    expect(gatewayPaymentInFlight(row.timestamps, NOW)).toBe(true);
    calls.length = 0;

    await expect(clearPaymentStarted(prisma as never, start)).resolves.toBe(
      true,
    );

    expect(calls).toEqual(['lock', 'read', 'write']);
    expect(row.timestamps).toEqual({ placedAt: '2026-10-28T09:00:00.000Z' });
    // The guest's cancel and the sweep are no longer held back.
    expect(gatewayPaymentInFlight(row.timestamps, NOW)).toBe(false);
  });

  it('leaves a newer start (another tab) alone', async () => {
    const later = new Date(NOW.getTime() + 5_000).toISOString();
    const row = openRow({
      timestamps: { paymentStartedAt: later, paymentStartedVia: 'dodo' },
    });
    const { prisma, tx } = db(row);
    await expect(clearPaymentStarted(prisma as never, start)).resolves.toBe(
      false,
    );
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(row.timestamps.paymentStartedAt).toBe(later);
  });

  it("leaves another gateway's start alone", async () => {
    const row = openRow({
      timestamps: {
        paymentStartedAt: start.startedAt,
        paymentStartedVia: 'stripe',
      },
    });
    const { prisma, tx } = db(row);
    await expect(clearPaymentStarted(prisma as never, start)).resolves.toBe(
      false,
    );
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('a gone order is a 404 from the lock, nothing written', async () => {
    const { prisma, tx } = db(null);
    await expect(
      clearPaymentStarted(prisma as never, start),
    ).rejects.toBeInstanceOf(NotFoundException);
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
