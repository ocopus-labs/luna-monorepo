/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call -- hand-built Prisma mocks are untyped */
import { HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { LoyaltyService } from './loyalty.service';

/**
 * Paying with points on a bill, and giving them back (BE-CUS-01/02/21).
 *
 * What this proves, rather than restates:
 *  - A redemption is one `redeem` ledger row carrying the order id and the
 *    unique key `redeem:<orderId>`, written through the order's `tx` under
 *    the account lock, with a CONDITIONAL decrement: when another terminal
 *    took the last points first (count 0) nothing is written.
 *  - A programme that's off (feature, switch, or "pay with points") refuses
 *    with LOYALTY_DISABLED before anything is written; once-per-day is
 *    judged on the business's day, not the server's.
 *  - Releases are deltas over what earlier releases of the same redemption
 *    gave back: a replay writes nothing, and partial-then-full refunds give
 *    back exactly what was redeemed, never more.
 *  - A refund settles BOTH sides pro rata to refunded ÷ total: the earn is
 *    reversed and the redeemed points released, preferring the credit-note
 *    amount over the money returned.
 *
 * The ledger mock is a small array: `findUnique`/`findMany`/`create` read and
 * write it, so idempotency is proven by the rows that exist, not by call
 * counts mirroring the implementation.
 */

const BIZ = 'r-1';
const TZ = 'Asia/Kolkata';

type Row = Record<string, any>;

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

/** The first argument of a mock's first call. */
const firstArg = (fn: jest.Mock): Row => fn.mock.calls[0][0];

interface Opts {
  loyalty?: Record<string, unknown>;
  features?: string[];
  account?: Partial<Row> | null;
  ledger?: Row[];
  order?: Row | null;
  refunds?: Row[];
}

const matchesWhere = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === 'OR') return (v as Row[]).some((w) => matchesWhere(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('startsWith' in v)
        return String(row[k] ?? '').startsWith(v.startsWith);
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
      if ('not' in v) return row[k] !== v.not;
      if ('gte' in v || 'lt' in v) return true; // date windows: not modelled
      throw new Error(`mock: unsupported filter on ${k}`);
    }
    return row[k] === v;
  });

const makeMocks = (opts: Opts = {}) => {
  const settings = {
    loyalty: {
      enabled: true,
      pointsPerUnit: 1,
      redemptionRate: 0.1,
      minimumRedemption: 100,
      redemption: { enabled: true, maxPctOfBill: 50, oncePerDay: false },
      ...opts.loyalty,
    },
  };
  const account: Row | null =
    opts.account === null
      ? null
      : {
          id: 'la-1',
          restaurantId: BIZ,
          customerId: 'c-1',
          points: 800,
          lifetimePoints: 800,
          tierId: null,
          ...opts.account,
        };
  const ledger: Row[] = [...(opts.ledger ?? [])];
  let seq = 0;

  const applyData = (data: Row) => {
    for (const [k, v] of Object.entries<any>(data)) {
      if (v && typeof v === 'object' && 'increment' in v)
        account[k] += v.increment;
      else if (v && typeof v === 'object' && 'decrement' in v)
        account[k] -= v.decrement;
      else account[k] = v;
    }
  };

  const tx = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        settings,
        timezone: TZ,
        enabledFeatures: opts.features ?? ['loyalty'],
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    loyaltyAccount: {
      findFirst: jest.fn(() => Promise.resolve(account && { id: account.id })),
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...account })),
      updateMany: jest.fn(({ where, data }: Row) => {
        if (!account || where.id !== account.id)
          return Promise.resolve({ count: 0 });
        if (
          where.points?.gte !== undefined &&
          account.points < where.points.gte
        ) {
          return Promise.resolve({ count: 0 });
        }
        applyData(data);
        return Promise.resolve({ count: 1 });
      }),
      update: jest.fn(({ data }: Row) => {
        applyData(data);
        return Promise.resolve({ ...account });
      }),
    },
    loyaltyTransaction: {
      findUnique: jest.fn(({ where }: Row) =>
        Promise.resolve(
          ledger.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null,
        ),
      ),
      findMany: jest.fn(({ where }: Row) =>
        Promise.resolve(ledger.filter((r) => matchesWhere(r, where))),
      ),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(({ data }: Row) => {
        if (
          data.idempotencyKey &&
          ledger.some((r) => r.idempotencyKey === data.idempotencyKey)
        ) {
          return Promise.reject(p2002());
        }
        const row = { id: `lt-${++seq}`, createdAt: new Date(), ...data };
        ledger.push(row);
        return Promise.resolve(row);
      }),
    },
    order: {
      findFirst: jest.fn().mockResolvedValue(opts.order ?? null),
    },
    refund: {
      findMany: jest.fn(() => Promise.resolve(opts.refunds ?? [])),
    },
  };
  // Top-level client: nothing in the order path may go through it.
  const prisma = {
    restaurant: { findUnique: jest.fn() },
    loyaltyAccount: {
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    loyaltyTransaction: { create: jest.fn(), findUnique: jest.fn() },
    $transaction: jest.fn(),
  };
  const service = new LoyaltyService(prisma as any);
  return { service, prisma, tx, ledger, account, settings };
};

type Mocks = ReturnType<typeof makeMocks>;

const expectNothingWritten = (m: Mocks) => {
  expect(m.tx.loyaltyAccount.updateMany).not.toHaveBeenCalled();
  expect(m.tx.loyaltyAccount.update).not.toHaveBeenCalled();
  expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
};

const expectTopLevelUntouched = (m: Mocks) => {
  expect(m.prisma.restaurant.findUnique).not.toHaveBeenCalled();
  expect(m.prisma.loyaltyAccount.updateMany).not.toHaveBeenCalled();
  expect(m.prisma.loyaltyAccount.update).not.toHaveBeenCalled();
  expect(m.prisma.loyaltyTransaction.create).not.toHaveBeenCalled();
  expect(m.prisma.$transaction).not.toHaveBeenCalled();
};

const redeem = (
  m: Mocks,
  over: Partial<Parameters<LoyaltyService['redeemForOrderTx']>[1]> = {},
) =>
  m.service.redeemForOrderTx(m.tx as any, {
    businessId: BIZ,
    orderId: 'o-1',
    orderNumber: 'A-101',
    customerId: 'c-1',
    points: 500,
    discountedSubtotal: 1000,
    seq: 1,
    userId: 'u-1',
    ...over,
  });

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterAll(() => jest.restoreAllMocks());

// ─────────────────────────── redeem on a bill ───────────────────────────

describe('LoyaltyService.redeemForOrderTx', () => {
  it('500 points on a ₹1,000 bill: one `redeem` row keyed redeem:<orderId>, balance −500, ₹50 off', async () => {
    const m = makeMocks({ account: { points: 800 } });
    const res = await redeem(m);

    expect(res).toEqual({
      customerId: 'c-1',
      points: 500,
      value: 50,
      rate: 0.1,
      maxPctOfBill: 50,
      seq: 1,
    });
    expect(m.account.points).toBe(300);
    expect(m.account.lifetimePoints).toBe(800); // spending never docks lifetime
    expect(m.ledger).toHaveLength(1);
    expect(m.ledger[0]).toMatchObject({
      loyaltyAccountId: 'la-1',
      restaurantId: BIZ,
      type: 'redeem',
      sourceType: 'order',
      points: -500,
      balance: 300,
      orderId: 'o-1',
      idempotencyKey: 'redeem:o-1',
      createdBy: 'u-1',
    });
    expectTopLevelUntouched(m);
  });

  it('locks the account and decrements conditionally, scoped to the business', async () => {
    const m = makeMocks();
    await redeem(m);

    expect(firstArg(m.tx.loyaltyAccount.findFirst).where).toEqual({
      restaurantId: BIZ,
      customerId: 'c-1',
    });
    const lockSql = (m.tx.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(lockSql).toMatch(
      /FROM "loyalty_accounts" WHERE "id" = \? FOR UPDATE/,
    );
    expect(m.tx.$queryRaw.mock.calls[0][1]).toBe('la-1');
    // The lock comes before the balance is read for the check.
    expect(m.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      m.tx.loyaltyAccount.findUniqueOrThrow.mock.invocationCallOrder[0],
    );
    expect(m.tx.loyaltyAccount.updateMany.mock.calls[0][0].where).toEqual({
      id: 'la-1',
      restaurantId: BIZ,
      points: { gte: 500 },
    });
  });

  it('a replacement redemption is keyed redeem:<orderId>:<seq>', async () => {
    const m = makeMocks();
    await redeem(m, { seq: 2 });
    expect(m.ledger[0].idempotencyKey).toBe('redeem:o-1:2');
  });

  it('concurrent last 500: the other terminal won (conditional count 0) → LOYALTY_INSUFFICIENT_POINTS, nothing written', async () => {
    const m = makeMocks({ account: { points: 500 } });
    // Our locked read saw 500, but the conditional decrement matches nothing.
    m.tx.loyaltyAccount.updateMany.mockResolvedValueOnce({ count: 0 });

    const err = await rejectionOf(redeem(m));
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_INSUFFICIENT_POINTS',
    });
    expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
    expect(m.ledger).toHaveLength(0);
  });

  it('refuses more than the locked balance before writing', async () => {
    const m = makeMocks({ account: { points: 499 } });
    const err = await rejectionOf(redeem(m));
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_INSUFFICIENT_POINTS',
      available: 499,
    });
    expectNothingWritten(m);
  });

  it('refuses a customer with no account yet', async () => {
    const m = makeMocks({ account: null });
    const err = await rejectionOf(redeem(m));
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_INSUFFICIENT_POINTS',
      available: 0,
    });
    expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
  });

  it('refuses above the cap: 50% of a ₹60 bill is 300 points, so 500 is too many', async () => {
    const m = makeMocks({ account: { points: 10_000 } });
    const err = await rejectionOf(redeem(m, { discountedSubtotal: 60 }));
    expect(err.getStatus()).toBe(422);
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_REDEMPTION_CAP',
      maxPoints: 300,
      maxValue: 30,
    });
    expectNothingWritten(m);
  });

  it.each([
    ['the loyalty feature is off', { features: [] }],
    ['the programme switch is off', { loyalty: { enabled: false } }],
    [
      '"pay with points" is off',
      {
        loyalty: {
          redemption: { enabled: false, maxPctOfBill: 50, oncePerDay: false },
        },
      },
    ],
  ])('refuses with LOYALTY_DISABLED when %s', async (_label, opts: Opts) => {
    const m = makeMocks(opts);
    const err = await rejectionOf(redeem(m));
    expect(err.getStatus()).toBe(422);
    expect(err.getResponse()).toMatchObject({ code: 'LOYALTY_DISABLED' });
    expectNothingWritten(m);
  });

  describe('once per day', () => {
    afterEach(() => jest.useRealTimers());

    const oncePerDay = {
      loyalty: {
        redemption: { enabled: true, maxPctOfBill: 50, oncePerDay: true },
      },
    };

    it('refuses a second redemption on another order the same business day', async () => {
      const m = makeMocks(oncePerDay);
      m.tx.loyaltyTransaction.count.mockResolvedValueOnce(1);
      const err = await rejectionOf(redeem(m));
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({ code: 'LOYALTY_ONCE_PER_DAY' });
      expectNothingWritten(m);
    });

    it("counts on the business's day (IST), not the server's, and excludes this order", async () => {
      // 20:00 UTC on 10 Oct is 01:30 IST on 11 Oct.
      jest.useFakeTimers({
        now: new Date('2026-10-10T20:00:00.000Z'),
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
      });
      const m = makeMocks(oncePerDay);
      await redeem(m);

      const where = m.tx.loyaltyTransaction.count.mock.calls[0][0].where;
      expect(where).toMatchObject({
        loyaltyAccountId: 'la-1',
        type: 'redeem',
        orderId: { not: 'o-1' },
      });
      expect(where.createdAt.gte.toISOString()).toBe(
        '2026-10-10T18:30:00.000Z',
      );
      expect(where.createdAt.lt.toISOString()).toBe('2026-10-11T18:30:00.000Z');
      expect(
        m.tx.loyaltyAccount.updateMany.mock.calls[0][0].data.lastRedeemedOn.toISOString(),
      ).toBe('2026-10-11T00:00:00.000Z');
    });

    it('is not checked when the setting is off', async () => {
      const m = makeMocks();
      await redeem(m);
      expect(m.tx.loyaltyTransaction.count).not.toHaveBeenCalled();
    });
  });
});

// ─────────────────────────── release ───────────────────────────

const redeemedRow = (over: Row = {}): Row => ({
  id: 'lt-redeem',
  loyaltyAccountId: 'la-1',
  restaurantId: BIZ,
  type: 'redeem',
  points: -500,
  orderId: 'o-1',
  idempotencyKey: 'redeem:o-1',
  ...over,
});

const release = (
  m: Mocks,
  over: Partial<Parameters<LoyaltyService['releaseRedemptionTx']>[1]> = {},
) =>
  m.service.releaseRedemptionTx(m.tx as any, {
    businessId: BIZ,
    orderId: 'o-1',
    redemption: { points: 500, seq: 1 },
    reason: 'order cancelled',
    ...over,
  });

const releases = (m: Mocks) =>
  m.ledger.filter((r) => r.type === 'redeem_release');

describe('LoyaltyService.releaseRedemptionTx', () => {
  it('a full release gives back all 500 as one `redeem_release` row', async () => {
    const m = makeMocks({ account: { points: 300 }, ledger: [redeemedRow()] });
    await expect(release(m)).resolves.toBe(500);

    expect(m.account.points).toBe(800);
    expect(m.account.lifetimePoints).toBe(800); // lifetime never moved
    expect(releases(m)).toEqual([
      expect.objectContaining({
        type: 'redeem_release',
        points: 500,
        balance: 800,
        orderId: 'o-1',
        restaurantId: BIZ,
        idempotencyKey: 'redeem_release:o-1:1',
      }),
    ]);
    expectTopLevelUntouched(m);
  });

  it('a replay writes no second row and gives back nothing more', async () => {
    const m = makeMocks({ account: { points: 300 }, ledger: [redeemedRow()] });
    await release(m);
    await expect(release(m)).resolves.toBe(0);
    expect(releases(m)).toHaveLength(1);
    expect(m.account.points).toBe(800);
  });

  it('a partial then a full refund release 250, then the other 250: never over-release', async () => {
    const m = makeMocks({ account: { points: 300 }, ledger: [redeemedRow()] });

    await expect(
      release(m, { fraction: 0.5, stateKey: 'refund:50000' }),
    ).resolves.toBe(250);
    await expect(
      release(m, { fraction: 1, stateKey: 'refund:100000' }),
    ).resolves.toBe(250);
    // A cancel afterwards (full, unkeyed) owes nothing.
    await expect(release(m)).resolves.toBe(0);
    // Nor does a smaller share replayed under a new key.
    await expect(
      release(m, { fraction: 0.5, stateKey: 'refund:50001' }),
    ).resolves.toBe(0);

    expect(releases(m).map((r) => r.points)).toEqual([250, 250]);
    expect(releases(m).map((r) => r.idempotencyKey)).toEqual([
      'redeem_release:o-1:1:refund:50000',
      'redeem_release:o-1:1:refund:100000',
    ]);
    expect(m.account.points).toBe(800);
  });

  it('floors a partial release (a third of 500 is 166)', async () => {
    const m = makeMocks({ account: { points: 300 }, ledger: [redeemedRow()] });
    await expect(
      release(m, { fraction: 1 / 3, stateKey: 'refund:33333' }),
    ).resolves.toBe(166);
  });

  it("another business's redemption is never released", async () => {
    const m = makeMocks({ ledger: [redeemedRow({ restaurantId: 'r-2' })] });
    await expect(release(m)).resolves.toBe(0);
    expectNothingWritten(m);
  });

  it('nothing to release when the order never redeemed', async () => {
    const m = makeMocks({ ledger: [] });
    await expect(release(m)).resolves.toBe(0);
    expectNothingWritten(m);
  });

  it('still posts when loyalty is off now (D17: reversals always post)', async () => {
    const m = makeMocks({
      features: [],
      loyalty: { enabled: false },
      account: { points: 300 },
      ledger: [redeemedRow()],
    });
    await expect(release(m)).resolves.toBe(500);
  });
});

// ─────────────────────────── refund settlement ───────────────────────────

describe('LoyaltyService.settleRefundsTx (100 earned, 500 redeemed on a ₹1,000 bill)', () => {
  const earnRow: Row = {
    id: 'lt-earn',
    loyaltyAccountId: 'la-1',
    restaurantId: BIZ,
    type: 'earn',
    sourceType: 'order',
    points: 100,
    orderId: 'o-1',
    idempotencyKey: 'earn:o-1',
  };
  const order = {
    pricing: {
      subtotal: 1000,
      total: 1000,
      loyaltyRedemption: {
        customerId: 'c-1',
        points: 500,
        value: 50,
        rate: 0.1,
        maxPctOfBill: 50,
        seq: 1,
      },
    },
  };
  const settle = (refunds: Row[], m?: Mocks) => {
    const mocks =
      m ??
      makeMocks({
        account: { points: 400, lifetimePoints: 2000 },
        ledger: [redeemedRow(), earnRow],
        order,
        refunds,
      });
    return {
      m: mocks,
      res: mocks.service.settleRefundsTx(mocks.tx as any, BIZ, 'o-1'),
    };
  };
  const rows = (m: Mocks, type: string) =>
    m.ledger.filter((r) => r.type === type);

  it('a full refund reverses −100 and releases +500, both through tx', async () => {
    const { m, res } = settle([{ amount: 1000, creditNoteAmount: null }]);
    await expect(res).resolves.toMatchObject({ released: 500 });

    expect(rows(m, 'reverse')).toEqual([
      expect.objectContaining({
        points: -100,
        claimedPoints: 100,
        idempotencyKey: 'reverse:o-1:refund:100000',
      }),
    ]);
    expect(rows(m, 'redeem_release')).toEqual([
      expect.objectContaining({
        points: 500,
        idempotencyKey: 'redeem_release:o-1:1:refund:100000',
      }),
    ]);
    expect(m.account.points).toBe(400 - 100 + 500);
    expect(m.account.lifetimePoints).toBe(2000 - 100);
    expectTopLevelUntouched(m);
  });

  it('scopes the order and its refunds to the business, counting only completed refunds', async () => {
    const { m, res } = settle([{ amount: 1000, creditNoteAmount: null }]);
    await res;
    expect(m.tx.order.findFirst.mock.calls[0][0].where).toEqual({
      id: 'o-1',
      restaurantId: BIZ,
    });
    expect(firstArg(m.tx.refund.findMany).where).toEqual({
      restaurantId: BIZ,
      status: 'completed',
      payment: { orderId: 'o-1' },
    });
  });

  it('a 50% refund reverses −50 and releases +250; the rest of the refund settles the delta', async () => {
    const refunds: Row[] = [{ amount: 500, creditNoteAmount: null }];
    const { m, res } = settle(refunds);
    await res;
    expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-50]);
    expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([250]);

    // Replay at the same cumulative amount: nothing new.
    await m.service.settleRefundsTx(m.tx as any, BIZ, 'o-1');
    expect(rows(m, 'reverse')).toHaveLength(1);
    expect(rows(m, 'redeem_release')).toHaveLength(1);

    // The second half is refunded: only the delta is written.
    refunds.push({ amount: 500, creditNoteAmount: null });
    await m.service.settleRefundsTx(m.tx as any, BIZ, 'o-1');
    expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-50, -50]);
    expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([250, 250]);
    expect(m.account.points).toBe(400 - 100 + 500);
  });

  it('counts the credit-note amount, not the money returned (an overpayment refund is not a bill refund)', async () => {
    const { m, res } = settle([{ amount: 1200, creditNoteAmount: 500 }]);
    await res;
    expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-50]);
    expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([250]);
  });

  it('a refund above the total settles as a full refund, never more', async () => {
    const { m, res } = settle([{ amount: 1500, creditNoteAmount: null }]);
    await res;
    expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-100]);
    expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([500]);
  });

  describe('QA-8 P3-1: a delivery order (₹1,000 food + ₹40 fee + ₹7.20 fee GST)', () => {
    const delivery = {
      pricing: {
        ...order.pricing,
        deliveryFee: 40,
        deliveryFeeTax: 7.2,
        total: 1047.2,
      },
    };
    const settleDelivery = (refunds: Row[]) => {
      const m = makeMocks({
        account: { points: 400, lifetimePoints: 2000 },
        ledger: [redeemedRow(), earnRow],
        order: delivery,
        refunds,
      });
      return { m, res: m.service.settleRefundsTx(m.tx as any, BIZ, 'o-1') };
    };

    it('a fee-only refund reverses nothing and gives no redeemed points back', async () => {
      const { m, res } = settleDelivery([
        { amount: 47.2, creditNoteAmount: null },
      ]);
      await expect(res).resolves.toEqual({ reversed: null, released: 0 });
      expectNothingWritten(m);
    });

    it('fee + half the food reverses half and releases half', async () => {
      const { m, res } = settleDelivery([
        { amount: 47.2, creditNoteAmount: null },
        { amount: 500, creditNoteAmount: null },
      ]);
      await res;
      expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-50]);
      expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([250]);
    });

    it('order does not matter: half the food first, then the fee, ends the same', async () => {
      const refunds: Row[] = [{ amount: 500, creditNoteAmount: null }];
      const { m, res } = settleDelivery(refunds);
      await res;
      refunds.push({ amount: 47.2, creditNoteAmount: null });
      await m.service.settleRefundsTx(m.tx as any, BIZ, 'o-1');
      const reversed = rows(m, 'reverse').reduce((s, r) => s - r.points, 0);
      const released = rows(m, 'redeem_release').reduce(
        (s, r) => s + r.points,
        0,
      );
      expect(reversed).toBe(50);
      expect(released).toBe(250);
    });

    it('a full refund reverses and releases everything', async () => {
      const { m, res } = settleDelivery([
        { amount: 1047.2, creditNoteAmount: null },
      ]);
      await res;
      expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-100]);
      expect(rows(m, 'redeem_release').map((r) => r.points)).toEqual([500]);
    });

    it('a reversal written under the old formula is topped up, never claimed twice', async () => {
      // Old formula: ₹47.20 of ₹1,047.20 claimed 4 points under refund:4720.
      const m = makeMocks({
        account: { points: 396, lifetimePoints: 1996 },
        ledger: [
          redeemedRow(),
          earnRow,
          {
            id: 'lt-old',
            loyaltyAccountId: 'la-1',
            restaurantId: BIZ,
            type: 'reverse',
            points: -4,
            claimedPoints: 4,
            orderId: 'o-1',
            idempotencyKey: 'reverse:o-1:refund:4720',
          },
        ],
        order: delivery,
        refunds: [
          { amount: 47.2, creditNoteAmount: null },
          { amount: 500, creditNoteAmount: null },
        ],
      });
      await m.service.settleRefundsTx(m.tx as any, BIZ, 'o-1');
      expect(rows(m, 'reverse').map((r) => r.points)).toEqual([-4, -46]);
    });
  });

  it('does nothing with no completed refunds, or for another business’s order', async () => {
    const none = settle([]);
    await expect(none.res).resolves.toEqual({ reversed: null, released: 0 });
    expectNothingWritten(none.m);

    const m = makeMocks({
      ledger: [redeemedRow(), earnRow],
      order: null,
      refunds: [{ amount: 1000 }],
    });
    await expect(
      m.service.settleRefundsTx(m.tx as any, 'r-2', 'o-1'),
    ).resolves.toEqual({
      reversed: null,
      released: 0,
    });
    expectNothingWritten(m);
  });
});
