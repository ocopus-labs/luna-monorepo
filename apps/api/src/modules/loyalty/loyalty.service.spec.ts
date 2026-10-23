/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call -- hand-built mocks and the schemaless fake db are untyped */
import 'reflect-metadata';
import { HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EARN_ON_SETTLEMENT_FROM, LoyaltyService } from './loyalty.service';
import { LoyaltyController } from './loyalty.controller';
import { UpdateLoyaltySettingsDto } from './dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  createFakeLoyaltyDb,
  type FakeLoyaltyDb,
} from '../../../test/helpers/fake-loyalty-db';

/**
 * Earning, adjusting, expiring and reversing points (customers-brief §8,
 * BE-CUS-03/05/19/20/21/32/47).
 *
 * What this proves, rather than restates:
 *  - Only the order's own customer earns, only on a completed order, only
 *    while the programme is live (D17), and only once (`earn:<orderId>`).
 *  - The earn is the tier multiplier on (subtotal − discount − points) and
 *    the single best promotion is a SEPARATE `promo:<orderId>:<id>` row;
 *    tiers only move up. All of it goes through the completing `tx`.
 *  - A failed earn never blocks completion: it rolls back to its savepoint
 *    and leaves a `loyalty.earn_pending` audit row for the sweep.
 *  - Manual adjustments are idempotent per key, can't overdraw, and never
 *    move lifetime points (so never the tier).
 *  - Expiry is FIFO over unspent credits and never goes negative; reversals
 *    never take more than the earn's own unexpired remainder, and a
 *    shortfall isn't claimed twice; the refund cron pages and re-reads only
 *    what changed.
 *
 * Contract tests use hand-built `prisma`/`tx` mocks. The race and multi-step
 * scenarios (concurrent awards, expiry, the refund cron, referrals) keep the
 * stateful fake db (`test/helpers/fake-loyalty-db`), which interleaves
 * concurrent calls between their reads and writes and rolls a failed
 * transaction back.
 */

const BIZ = 'r-1';
const DAY = 24 * 60 * 60 * 1000;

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

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterAll(() => jest.restoreAllMocks());

// ═══════════════════════════ hand-built mocks ═══════════════════════════

const TIERS = [
  {
    id: 't-s',
    restaurantId: BIZ,
    name: 'Silver',
    minPoints: 0,
    multiplier: new Prisma.Decimal(1),
  },
  {
    id: 't-g',
    restaurantId: BIZ,
    name: 'Gold',
    minPoints: 2000,
    multiplier: new Prisma.Decimal('1.5'),
  },
  {
    id: 't-p',
    restaurantId: BIZ,
    name: 'Platinum',
    minPoints: 5000,
    multiplier: new Prisma.Decimal(2),
  },
];

interface EarnOpts {
  loyalty?: Record<string, unknown>;
  features?: string[];
  account?: Partial<Row>;
  promotions?: Row[];
  existingEarn?: boolean;
  customer?: Row | null;
}

const makeMocks = (opts: EarnOpts = {}) => {
  const account: Row = {
    id: 'la-1',
    restaurantId: BIZ,
    customerId: 'c-1',
    points: 0,
    lifetimePoints: 0,
    tierId: null,
    ...opts.account,
  };
  const ledger: Row[] = [];
  const tx = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        settings: {
          loyalty: {
            enabled: true,
            pointsPerUnit: 1,
            redemptionRate: 0.1,
            ...opts.loyalty,
          },
        },
        timezone: 'Asia/Kolkata',
        enabledFeatures: opts.features ?? ['loyalty'],
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    customer: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.customer === undefined
            ? { id: 'c-1', status: 'active' }
            : opts.customer,
        ),
    },
    loyaltyTier: {
      count: jest.fn().mockResolvedValue(TIERS.length),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue(TIERS),
    },
    loyaltyPromotion: {
      findMany: jest.fn().mockResolvedValue(opts.promotions ?? []),
    },
    loyaltyAccount: {
      upsert: jest.fn(() => Promise.resolve({ ...account })),
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...account })),
      update: jest.fn(({ data }: Row) => {
        for (const [k, v] of Object.entries<any>(data)) {
          if (v && typeof v === 'object' && 'increment' in v)
            account[k] += v.increment;
          else if (v && typeof v === 'object' && 'decrement' in v)
            account[k] -= v.decrement;
          else account[k] = v;
        }
        return Promise.resolve({ ...account });
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    loyaltyTransaction: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.existingEarn ? { id: 'lt-earlier' } : null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }: Row) => {
        ledger.push(data);
        return Promise.resolve({ id: `lt-${ledger.length}`, ...data });
      }),
    },
    order: { findFirst: jest.fn().mockResolvedValue(null) },
    refund: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    customer: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }) },
    loyaltyAccount: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...account })),
      update: jest.fn(),
    },
    loyaltyTransaction: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
      Promise.resolve().then(() => cb(tx)),
    ),
  };
  const service = new LoyaltyService(prisma as any);
  return { service, prisma, tx, account, ledger };
};

type Mocks = ReturnType<typeof makeMocks>;

const completedOrder = (over: Row = {}) => ({
  id: 'o-1',
  orderNumber: 'A-101',
  customerId: 'c-1',
  status: 'completed',
  pricing: { subtotal: 1000, discountAmount: 0, total: 1050 },
  ...over,
});

const earn = (m: Mocks, over: Row = {}) =>
  m.service.earnForOrderTx(m.tx as any, BIZ, completedOrder(over));

const expectNoEarn = (m: Mocks) => {
  expect(m.tx.loyaltyAccount.update).not.toHaveBeenCalled();
  expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
};

// ─────────────────────────── eligibility ───────────────────────────

describe('LoyaltyService.earnForOrderTx: who earns', () => {
  it('a walk-in (no customer) earns nothing and touches nothing', async () => {
    const m = makeMocks();
    await expect(earn(m, { customerId: null })).resolves.toBeNull();
    expect(m.tx.restaurant.findUnique).not.toHaveBeenCalled();
    expectNoEarn(m);
  });

  it('QA P2-8: a fully paid order earns before it is completed (a cafe never taps Complete)', async () => {
    const m = makeMocks();
    await earn(m, { status: 'active', paymentStatus: 'paid' });
    expect(m.tx.loyaltyTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ idempotencyKey: 'earn:o-1' }),
      }),
    );
  });

  it('QA P2-8: a partly paid or cancelled order does not earn', async () => {
    for (const over of [
      { status: 'active', paymentStatus: 'partial' },
      { status: 'serving', paymentStatus: 'pending' },
      { status: 'cancelled', paymentStatus: 'paid' },
    ]) {
      const m = makeMocks();
      const err = await rejectionOf(earn(m, over));
      expect(err.getResponse()).toMatchObject({
        code: 'LOYALTY_ORDER_NOT_ELIGIBLE',
      });
      expectNoEarn(m);
    }
    expect(LoyaltyService.earnEligible({ status: 'completed' })).toBe(true);
    expect(
      LoyaltyService.earnEligible({ status: 'ready', paymentStatus: 'paid' }),
    ).toBe(true);
  });

  it('QA P2-8: completing after the settling payment earned adds nothing (one earn key)', async () => {
    const m = makeMocks({ existingEarn: true });
    await expect(
      earn(m, { status: 'completed', paymentStatus: 'paid' }),
    ).resolves.toBeNull();
    expectNoEarn(m);
  });

  it('an order that is not completed → LOYALTY_ORDER_NOT_ELIGIBLE', async () => {
    const m = makeMocks();
    const err = await rejectionOf(earn(m, { status: 'ready' }));
    expect(err.getStatus()).toBe(422);
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_ORDER_NOT_ELIGIBLE',
    });
    expectNoEarn(m);
  });

  it.each([
    ['the programme switch is off', { loyalty: { enabled: false } }],
    ['the loyalty feature is off', { features: [] }],
  ])('earns nothing when %s (D17)', async (_l, opts: EarnOpts) => {
    const m = makeMocks(opts);
    await expect(earn(m)).resolves.toBeNull();
    expectNoEarn(m);
  });

  it('a second earn for the order (key earn:<orderId> exists) writes nothing', async () => {
    const m = makeMocks({ existingEarn: true });
    await expect(earn(m)).resolves.toBeNull();
    expect(m.tx.loyaltyTransaction.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { idempotencyKey: 'earn:o-1' } }),
    );
    expectNoEarn(m);
  });

  it.each([
    ['erased', { id: 'c-1', status: 'erased' }],
    ['merged', { id: 'c-1', status: 'merged' }],
    ['in another business (lookup scoped by restaurantId)', null],
  ])('a customer that is %s earns nothing', async (_l, customer) => {
    const m = makeMocks({ customer });
    await expect(earn(m)).resolves.toBeNull();
    expect(m.tx.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: 'c-1',
      restaurantId: BIZ,
    });
    expectNoEarn(m);
  });

  it('awardPointsForOrder: crediting a customer the order does not belong to → LOYALTY_ORDER_NOT_ELIGIBLE', async () => {
    const m = makeMocks();
    m.tx.order.findFirst.mockResolvedValueOnce(
      completedOrder({ customerId: 'c-2' }),
    );
    const err = await rejectionOf(
      m.service.awardPointsForOrder(BIZ, 'c-1', 'o-1'),
    );
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_ORDER_NOT_ELIGIBLE',
    });
    expect(m.tx.order.findFirst.mock.calls[0][0].where).toEqual({
      id: 'o-1',
      restaurantId: BIZ,
    });
    expectNoEarn(m);
  });

  it('awardPointsForOrder: a lost race on the earn key (P2002) is a no-op, not an error', async () => {
    const m = makeMocks();
    m.tx.order.findFirst.mockResolvedValueOnce(completedOrder());
    m.tx.loyaltyTransaction.create.mockRejectedValueOnce(p2002());
    await expect(
      m.service.awardPointsForOrder(BIZ, 'c-1', 'o-1'),
    ).resolves.toBeNull();
  });
});

// ─────────────────────────── amounts ───────────────────────────

describe('LoyaltyService.earnForOrderTx: how much', () => {
  it('Gold ×1.5 on a ₹1,000 base at 0.1 point/₹ earns 150, through tx', async () => {
    const m = makeMocks({
      loyalty: { pointsPerUnit: 0.1 },
      account: { points: 300, lifetimePoints: 2500, tierId: 't-g' },
    });
    // ₹1,100 subtotal − ₹50 coupon − ₹50 of points = ₹1,000 base.
    await earn(m, {
      pricing: {
        subtotal: 1100,
        discountAmount: 50,
        loyaltyRedemption: { value: 50, points: 500 },
        total: 1050,
      },
    });

    expect(m.ledger).toEqual([
      expect.objectContaining({
        loyaltyAccountId: 'la-1',
        restaurantId: BIZ,
        type: 'earn',
        sourceType: 'order',
        points: 150,
        balance: 450,
        orderId: 'o-1',
        idempotencyKey: 'earn:o-1',
        expiresAt: null,
      }),
    ]);
    expect(m.account.points).toBe(450);
    expect(m.account.lifetimePoints).toBe(2650);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expect(m.prisma.loyaltyTransaction.create).not.toHaveBeenCalled();
  });

  it('₹19.99 at 1 point/₹ earns 19 (floored, exact)', async () => {
    const m = makeMocks();
    await earn(m, {
      pricing: { subtotal: 19.99, discountAmount: 0, total: 19.99 },
    });
    expect(m.ledger[0].points).toBe(19);
  });

  it('a ×2 promotion in its window adds the extra as its own promo:<orderId>:<id> row', async () => {
    const m = makeMocks({
      promotions: [
        {
          id: 'pr-2x',
          name: 'Double Diwali',
          type: 'multiplier',
          bonusPoints: null,
          multiplier: new Prisma.Decimal(2),
          conditions: null,
        },
        {
          id: 'pr-50',
          name: '+50',
          type: 'bonus_points',
          bonusPoints: 50,
          multiplier: null,
          conditions: null,
        },
      ],
    });
    await earn(m);

    expect(m.ledger).toEqual([
      expect.objectContaining({
        type: 'earn',
        sourceType: 'order',
        points: 1000,
        idempotencyKey: 'earn:o-1',
      }),
      expect.objectContaining({
        type: 'earn',
        sourceType: 'promotion',
        points: 1000,
        balance: 2000,
        orderId: 'o-1',
        idempotencyKey: 'promo:o-1:pr-2x',
      }),
    ]);
    expect(m.account.points).toBe(2000);

    const where = m.tx.loyaltyPromotion.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ restaurantId: BIZ, active: true });
    const now = Date.now();
    expect(where.startDate.lte.getTime()).toBeLessThanOrEqual(now);
    expect(where.endDate.gte.getTime()).toBeLessThanOrEqual(now);
    expect(where.endDate.gte.getTime()).toBeGreaterThan(now - 5000);
  });

  it('no promotion row when none applies', async () => {
    const m = makeMocks({
      promotions: [
        {
          id: 'pr-big',
          name: 'Big bills',
          type: 'multiplier',
          bonusPoints: null,
          multiplier: 2,
          conditions: { minOrderAmount: 5000 },
        },
      ],
    });
    await earn(m);
    expect(m.ledger.map((r) => r.idempotencyKey)).toEqual(['earn:o-1']);
  });

  it('stamps expiresAt when the programme expires points', async () => {
    const m = makeMocks({ loyalty: { pointsExpiryDays: 30 } });
    const before = Date.now();
    await earn(m);
    const expiresAt: Date = m.ledger[0].expiresAt;
    expect(expiresAt.getTime() - before).toBeGreaterThan(29.9 * DAY);
    expect(expiresAt.getTime() - before).toBeLessThan(30.1 * DAY);
  });
});

// ─────────────────────────── tiers ───────────────────────────

describe('LoyaltyService.earnForOrderTx: tier moves', () => {
  it('moves up when lifetime crosses a threshold', async () => {
    const m = makeMocks({
      account: { points: 100, lifetimePoints: 1900, tierId: 't-s' },
    });
    await earn(m, {
      pricing: { subtotal: 150, discountAmount: 0, total: 150 },
    });
    expect(m.tx.loyaltyAccount.update.mock.calls[0][0].data.tierId).toBe('t-g');
    expect(m.account.tierId).toBe('t-g');
  });

  it('never moves down: a Platinum member whose lifetime fell keeps Platinum (and its ×2)', async () => {
    const m = makeMocks({
      account: { points: 0, lifetimePoints: 100, tierId: 't-p' },
    });
    await earn(m, {
      pricing: { subtotal: 100, discountAmount: 0, total: 100 },
    });
    expect(m.tx.loyaltyAccount.update.mock.calls[0][0].data).not.toHaveProperty(
      'tierId',
    );
    expect(m.account.tierId).toBe('t-p');
    expect(m.ledger[0].points).toBe(200);
  });

  it('seeds the default tiers when a business has none', async () => {
    const m = makeMocks();
    m.tx.loyaltyTier.count.mockResolvedValueOnce(0);
    await earn(m);
    expect(m.tx.loyaltyTier.createMany).toHaveBeenCalledTimes(1);
    const data = m.tx.loyaltyTier.createMany.mock.calls[0][0].data;
    expect(data.map((t: Row) => [t.name, t.minPoints, t.restaurantId])).toEqual(
      [
        ['Silver', 0, BIZ],
        ['Gold', 2000, BIZ],
        ['Platinum', 5000, BIZ],
      ],
    );
  });
});

// ─────────────────────────── never block completion ───────────────────────────

describe('LoyaltyService.earnOnCompletionTx', () => {
  const sql = (m: Mocks) => m.tx.$executeRawUnsafe.mock.calls.map((c) => c[0]);

  it('a failing earn rolls back to its savepoint, audits loyalty.earn_pending, and does not throw', async () => {
    const m = makeMocks();
    m.tx.loyaltyAccount.update.mockRejectedValueOnce(
      new Error('deadlock detected'),
    );

    await expect(
      m.service.earnOnCompletionTx(m.tx as any, BIZ, completedOrder()),
    ).resolves.toBeUndefined();

    expect(sql(m)).toEqual([
      'SAVEPOINT loyalty_earn',
      'ROLLBACK TO SAVEPOINT loyalty_earn',
    ]);
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.tx.auditLog.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: BIZ,
      action: 'loyalty.earn_pending',
      resource: 'order',
      resourceId: 'o-1',
    });
    // The audit row is written after the rollback, so it survives it.
    expect(m.tx.auditLog.create.mock.invocationCallOrder[0]).toBeGreaterThan(
      m.tx.$executeRawUnsafe.mock.invocationCallOrder[1],
    );
  });

  it('an ineligible order (not completed) is deferred the same way, never thrown', async () => {
    const m = makeMocks();
    await expect(
      m.service.earnOnCompletionTx(
        m.tx as any,
        BIZ,
        completedOrder({ status: 'ready' }),
      ),
    ).resolves.toBeUndefined();
    expect(sql(m)).toContain('ROLLBACK TO SAVEPOINT loyalty_earn');
  });

  it('a successful earn releases the savepoint and audits nothing', async () => {
    const m = makeMocks();
    await m.service.earnOnCompletionTx(m.tx as any, BIZ, completedOrder());
    expect(sql(m)).toEqual([
      'SAVEPOINT loyalty_earn',
      'RELEASE SAVEPOINT loyalty_earn',
    ]);
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
    expect(m.ledger).toHaveLength(1);
  });

  it('a walk-in opens no savepoint', async () => {
    const m = makeMocks();
    await m.service.earnOnCompletionTx(
      m.tx as any,
      BIZ,
      completedOrder({ customerId: null }),
    );
    expect(m.tx.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('LoyaltyService.runEarnSweep', () => {
  it('awards each missed order once, counts only real awards, and survives a failure', async () => {
    const m = makeMocks();
    m.prisma.$queryRaw.mockResolvedValueOnce([
      { id: 'o-1', restaurant_id: BIZ, customer_id: 'c-1' },
      { id: 'o-2', restaurant_id: BIZ, customer_id: 'c-2' },
      { id: 'o-3', restaurant_id: 'r-2', customer_id: 'c-3' },
    ]);
    const award = jest
      .spyOn(m.service, 'awardPointsForOrder')
      .mockResolvedValueOnce({ id: 'la-1' } as any)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(null);

    await expect(m.service.runEarnSweep(new Date())).resolves.toBe(1);
    expect(award.mock.calls).toEqual([
      [BIZ, 'c-1', 'o-1'],
      [BIZ, 'c-2', 'o-2'],
      ['r-2', 'c-3', 'o-3'],
    ]);
    // Only live programmes, and only orders with no earn row yet.
    const query = (m.prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(query).toMatch(/'loyalty' = ANY/);
    expect(query).toMatch(/->> 'enabled'/);
    expect(query).toMatch(/NOT EXISTS[\s\S]*'earn:' \|\| o\."id"/);
    // QA P2-8: paid bills never completed are swept too, but only from the
    // rule's start (no backfill of earlier bills).
    expect(query).toMatch(/payment_status" = 'paid'/);
    const values = m.prisma.$queryRaw.mock.calls[0].slice(1);
    expect(values).toContainEqual(EARN_ON_SETTLEMENT_FROM);
  });
});

// ─────────────────────────── adjust ───────────────────────────

describe('LoyaltyService.adjustPoints', () => {
  it('a +50 adjustment: relative increment, lifetime untouched, keyed adjust:<biz>:<key>, reason kept out of the audit', async () => {
    const m = makeMocks({ account: { points: 100, lifetimePoints: 900 } });
    await m.service.adjustPoints(
      BIZ,
      'c-1',
      50,
      '  goodwill: cold food  ',
      'u-1',
      'k-1',
    );

    const write = m.tx.loyaltyAccount.updateMany.mock.calls[0][0];
    expect(write.where).toEqual({ id: 'la-1' });
    expect(write.data).toEqual({ points: { increment: 50 } }); // no lifetimePoints, no tierId
    expect(m.ledger).toEqual([
      expect.objectContaining({
        type: 'adjust',
        sourceType: 'manual',
        points: 50,
        restaurantId: BIZ,
        createdBy: 'u-1',
        description: 'goodwill: cold food',
        idempotencyKey: 'adjust:r-1:k-1',
      }),
    ]);
    const audit = m.tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'loyalty.points_adjusted',
      details: { customerId: 'c-1', points: 50 },
    });
    expect(JSON.stringify(audit)).not.toContain('cold food');
  });

  it('a replay with the same key returns the account and writes nothing', async () => {
    const m = makeMocks({ account: { points: 150 } });
    m.tx.loyaltyTransaction.findUnique.mockResolvedValueOnce({
      account: {
        id: 'la-1',
        points: 150,
        restaurantId: 'r-1',
        customerId: 'c-1',
      },
    });

    const res = await m.service.adjustPoints(
      BIZ,
      'c-1',
      50,
      'goodwill',
      'u-1',
      'k-1',
    );
    expect(res).toMatchObject({ id: 'la-1', points: 150 });
    expect(m.tx.loyaltyTransaction.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { idempotencyKey: 'adjust:r-1:k-1' } }),
    );
    expect(m.tx.loyaltyAccount.updateMany).not.toHaveBeenCalled();
    expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('a concurrent replay that loses the unique race returns the winner’s account', async () => {
    const m = makeMocks({ account: { points: 150 } });
    m.tx.loyaltyTransaction.create.mockRejectedValueOnce(p2002());
    m.prisma.loyaltyTransaction.findUnique.mockResolvedValueOnce({
      account: {
        id: 'la-1',
        points: 150,
        restaurantId: 'r-1',
        customerId: 'c-1',
      },
    });

    await expect(
      m.service.adjustPoints(BIZ, 'c-1', 50, 'goodwill', 'u-1', 'k-1'),
    ).resolves.toMatchObject({ id: 'la-1' });
  });

  it('a key reused for another customer is refused (409 IDEMPOTENCY_KEY_REUSED)', async () => {
    const m = makeMocks({ account: { points: 150 } });
    m.tx.loyaltyTransaction.findUnique.mockResolvedValueOnce({
      account: {
        id: 'la-9',
        points: 10,
        restaurantId: 'r-1',
        customerId: 'c-9',
      },
    });
    const err = await rejectionOf(
      m.service.adjustPoints(BIZ, 'c-1', 50, 'goodwill', 'u-1', 'k-1'),
    );
    expect(err.getResponse()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
  });

  it('a negative adjustment beyond the balance → LOYALTY_ADJUST_NEGATIVE, nothing written', async () => {
    const m = makeMocks({ account: { points: 100 } });
    m.tx.loyaltyAccount.updateMany.mockResolvedValueOnce({ count: 0 });

    const err = await rejectionOf(
      m.service.adjustPoints(BIZ, 'c-1', -500, 'fix', 'u-1'),
    );
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'LOYALTY_ADJUST_NEGATIVE',
    });
    const write = m.tx.loyaltyAccount.updateMany.mock.calls[0][0];
    expect(write.where).toEqual({ id: 'la-1', points: { gte: 500 } });
    expect(write.data).toEqual({ points: { decrement: 500 } });
    expect(m.tx.loyaltyTransaction.create).not.toHaveBeenCalled();
  });

  it.each([0, 1.5, 1_000_001])(
    'refuses an adjustment of %p',
    async (points) => {
      const m = makeMocks();
      const err = await rejectionOf(
        m.service.adjustPoints(BIZ, 'c-1', points, 'x', 'u-1'),
      );
      expect(err.getStatus()).toBe(400);
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it("refuses another business's customer before opening a transaction", async () => {
    const m = makeMocks();
    m.prisma.customer.findFirst.mockResolvedValueOnce(null);
    const err = await rejectionOf(
      m.service.adjustPoints(BIZ, 'c-x', 50, 'x', 'u-1'),
    );
    expect(err.getStatus()).toBe(404);
    expect(m.prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: 'c-x',
      restaurantId: BIZ,
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });
});

// ─────────────────────────── tiers config ───────────────────────────

describe('LoyaltyService.configureTiers', () => {
  it.each([
    [
      'non-increasing thresholds',
      [
        { name: 'Silver', minPoints: 0, multiplier: 1 },
        { name: 'Gold', minPoints: 0, multiplier: 1.5 },
      ],
    ],
    [
      'a first tier above 0',
      [{ name: 'Silver', minPoints: 500, multiplier: 1 }],
    ],
    [
      'duplicate names',
      [
        { name: 'Gold', minPoints: 0, multiplier: 1 },
        { name: 'gold', minPoints: 2000, multiplier: 1.5 },
      ],
    ],
  ])(
    'rejects %s with LOYALTY_TIER_ORDER and writes nothing',
    async (_l, tiers) => {
      const m = makeMocks();
      const err = await rejectionOf(m.service.configureTiers(BIZ, tiers));
      expect(err.getStatus()).toBe(422);
      expect(err.getResponse()).toMatchObject({ code: 'LOYALTY_TIER_ORDER' });
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
});

// ═══════════════════════════ stateful fake db ═══════════════════════════

function setup(
  loyalty: Record<string, unknown> = {},
  timezone = 'UTC',
): { db: FakeLoyaltyDb; service: LoyaltyService } {
  const db = createFakeLoyaltyDb();
  for (const id of ['r-1', 'r-2']) {
    db.insert('restaurant', {
      id,
      timezone,
      enabledFeatures: ['loyalty'],
      settings: {
        loyalty: {
          enabled: true,
          pointsPerUnit: 1,
          minimumRedemption: 1,
          ...loyalty,
        },
      },
    });
    // A tier table exists, so the earn doesn't seed one (the fake has no createMany).
    db.insert('loyaltyTier', {
      restaurantId: id,
      name: 'Silver',
      minPoints: 0,
      multiplier: 1,
      sortOrder: 0,
    });
  }
  db.insert('customer', { id: 'c-1', restaurantId: 'r-1' });
  db.insert('customer', { id: 'c-2', restaurantId: 'r-1' });
  db.insert('customer', { id: 'c-3', restaurantId: 'r-1' });
  db.insert('customer', { id: 'x-1', restaurantId: 'r-2' });

  // The fake has no promotions table: no promotions are running.
  const client = db.client as any;
  const begin = client.$transaction;
  client.$transaction = (cb: (t: any) => unknown) =>
    begin((t: any) => {
      t.loyaltyPromotion = { findMany: () => Promise.resolve([]) };
      return cb(t);
    });
  return { db, service: new LoyaltyService(db.client) };
}

function seedOrder(
  db: FakeLoyaltyDb,
  id: string,
  over: Record<string, any> = {},
) {
  return db.insert('order', {
    id,
    restaurantId: 'r-1',
    customerId: 'c-1',
    status: 'completed',
    pricing: { subtotal: 100, discountAmount: 0, total: 100 },
    ...over,
  });
}

const account = (db: FakeLoyaltyDb, customerId = 'c-1') =>
  db.tables.loyaltyAccount.find((a) => a.customerId === customerId);
const ledger = (db: FakeLoyaltyDb, type?: string) =>
  db.tables.loyaltyTransaction.filter((t) => !type || t.type === type);
const openAccount = (db: FakeLoyaltyDb, customerId = 'c-1') =>
  db.insert('loyaltyAccount', { customerId, restaurantId: 'r-1' });

// ─────────────────────────── earn races ───────────────────────────

describe('awardPointsForOrder under concurrency (INF-08 / CUS-11)', () => {
  it('three concurrent awards for one order write exactly one earn row', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1');

    const results = await Promise.all([
      service.awardPointsForOrder('r-1', 'c-1', 'o-1'),
      service.awardPointsForOrder('r-1', 'c-1', 'o-1'),
      service.awardPointsForOrder('r-1', 'c-1', 'o-1'),
    ]);

    expect(ledger(db, 'earn')).toHaveLength(1);
    expect(ledger(db, 'earn')[0].idempotencyKey).toBe('earn:o-1');
    expect(account(db).points).toBe(100);
    expect(account(db).lifetimePoints).toBe(100);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it('a later retry is a no-op', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1');
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    await expect(
      service.awardPointsForOrder('r-1', 'c-1', 'o-1'),
    ).resolves.toBeNull();
    expect(account(db).points).toBe(100);
  });

  it('₹19.99 at 100 points/₹ earns 1999 end to end', async () => {
    const { db, service } = setup({ pointsPerUnit: 100 });
    seedOrder(db, 'o-1', {
      pricing: { subtotal: 19.99, discountAmount: 0, total: 19.99 },
    });
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(account(db).points).toBe(1999);
  });

  it('interleaved earns and negative adjustments lose no update; adjustments leave lifetime alone', async () => {
    const { db, service } = setup();
    openAccount(db).points = 300;

    const later = async <T>(turns: number, fn: () => Promise<T>) => {
      for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
      return fn();
    };
    const ops: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i++) {
      seedOrder(db, `o-${i}`);
      ops.push(
        later(i, () => service.awardPointsForOrder('r-1', 'c-1', `o-${i}`)),
      );
      ops.push(
        later(i * 2 + 1, () =>
          service.adjustPoints('r-1', 'c-1', -10, 'fix', 'u-1'),
        ),
      );
    }
    await Promise.all(ops);

    expect(account(db).points).toBe(300 + 6 * 100 - 6 * 10);
    expect(account(db).lifetimePoints).toBe(600);
  });

  it('a negative adjustment cannot overdraw under concurrency', async () => {
    const { db, service } = setup();
    openAccount(db).points = 60;

    const settled = await Promise.allSettled([
      service.adjustPoints('r-1', 'c-1', -50, 'fix', 'u-1'),
      service.adjustPoints('r-1', 'c-1', -50, 'fix', 'u-1'),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(account(db).points).toBe(10);
    expect(ledger(db, 'adjust')).toHaveLength(1);
  });
});

// ─────────────────────────── expiry ───────────────────────────

describe('points expiry (CUS-22)', () => {
  function seedCredits(
    credits: Array<{ points: number; expiresAt: Date | null; type?: string }>,
    balance: number,
  ) {
    const ctx = setup();
    const acct = openAccount(ctx.db);
    for (const c of credits) {
      ctx.db.insert('loyaltyTransaction', {
        loyaltyAccountId: acct.id,
        restaurantId: 'r-1',
        type: c.type ?? 'earn',
        points: c.points,
        balance: 0,
        description: 'seed',
        expiresAt: c.expiresAt,
      });
    }
    acct.points = balance;
    return ctx;
  }

  const past = new Date(Date.now() - DAY);
  const future = new Date(Date.now() + 10 * DAY);

  it('earns carry no expiry by default, and the cron is a no-op', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1');
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(ledger(db, 'earn')[0].expiresAt).toBeNull();

    await service.expirePoints();
    expect(account(db).points).toBe(100);
    expect(ledger(db, 'expire')).toHaveLength(0);
  });

  it('two due 80-pt credits on a 100 balance expire 100 (FIFO), never going negative', async () => {
    // 160 earned, 60 already spent from the oldest credit.
    const { db, service } = seedCredits(
      [
        { points: 80, expiresAt: past },
        { points: 80, expiresAt: past },
      ],
      100,
    );
    await service.runPointsExpiry(new Date());

    expect(account(db).points).toBe(0);
    expect(ledger(db, 'expire').map((t) => t.points)).toEqual([-20, -80]);
    expect(ledger(db, 'earn').every((t) => t.expired)).toBe(true);
  });

  it('does not expire points that were already redeemed', async () => {
    const { db, service } = seedCredits([{ points: 100, expiresAt: past }], 0);
    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'expire')).toHaveLength(0);
    expect(ledger(db, 'earn')[0].expired).toBe(true);
  });

  it('expires only the unspent remainder of the due credit, keeping newer credits', async () => {
    // 100 (due) + 50 (not due), 30 spent → balance 120 = 70 old + 50 new.
    const { db, service } = seedCredits(
      [
        { points: 100, expiresAt: past },
        { points: 50, expiresAt: future },
      ],
      120,
    );
    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(50);
    expect(ledger(db, 'expire')[0].points).toBe(-70);
  });

  it.each([
    [
      'the programme switch',
      (r: Row, on: boolean) => (r.settings.loyalty.enabled = on),
    ],
    [
      'the loyalty feature',
      (r: Row, on: boolean) => (r.enabledFeatures = on ? ['loyalty'] : []),
    ],
  ])(
    'freezes balances while %s is off, and expires once it is back on',
    async (_l, toggle) => {
      const { db, service } = seedCredits(
        [{ points: 100, expiresAt: past }],
        100,
      );
      const r = db.tables.restaurant.find((x) => x.id === 'r-1');
      toggle(r, false);
      await service.runPointsExpiry(new Date());
      expect(account(db).points).toBe(100);
      expect(ledger(db, 'earn')[0].expired).toBe(false);

      toggle(r, true);
      await service.runPointsExpiry(new Date());
      expect(account(db).points).toBe(0);
    },
  );

  it('two concurrent runs deduct once, and a re-run is a no-op', async () => {
    const { db, service } = seedCredits(
      [{ points: 100, expiresAt: past }],
      100,
    );
    await Promise.all([
      service.runPointsExpiry(new Date()),
      service.runPointsExpiry(new Date()),
    ]);
    await service.runPointsExpiry(new Date());

    expect(account(db).points).toBe(0);
    expect(ledger(db, 'expire')).toHaveLength(1);
    expect(ledger(db, 'expire')[0].idempotencyKey).toBe(
      `expire:${ledger(db, 'earn')[0].id}`,
    );
  });
});

// ─────────────────────────── reversals and the refund cron ───────────────────────────

describe('point reversal on cancel / refund', () => {
  async function earned(over: Record<string, any> = {}) {
    const ctx = setup();
    seedOrder(ctx.db, 'o-1', over);
    await ctx.service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    return ctx;
  }

  function refund(
    db: FakeLoyaltyDb,
    amount: number,
    status: 'pending' | 'completed' | 'failed' = 'completed',
    orderId = 'o-1',
  ) {
    const paymentId =
      db.tables.payment.find((p) => p.orderId === orderId)?.id ??
      db.insert('payment', { orderId, restaurantId: 'r-1' }).id;
    return db.insert('refund', {
      paymentId,
      restaurantId: 'r-1',
      amount,
      status,
      refundedAt: new Date(),
    });
  }

  it('a cancel reverses the earn exactly once, even when duplicated', async () => {
    const { db, service } = await earned();
    await Promise.all([
      service.reversePointsForOrder('r-1', 'o-1', 'cancelled'),
      service.reversePointsForOrder('r-1', 'o-1', 'cancelled'),
    ]);
    await service.reversePointsForOrder('r-1', 'o-1', 'cancelled');

    expect(ledger(db, 'reverse')).toHaveLength(1);
    expect(ledger(db, 'reverse')[0].idempotencyKey).toBe('reverse:o-1:full');
    expect(account(db).points).toBe(0);
    expect(account(db).lifetimePoints).toBe(0);
  });

  it('partial refunds reverse proportionally; reconciliation is idempotent', async () => {
    const { db, service } = await earned();

    refund(db, 40);
    await service.runRefundReversals(new Date());
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(60);
    expect(ledger(db, 'reverse')).toHaveLength(1);

    refund(db, 60); // now fully refunded
    await Promise.all([
      service.runRefundReversals(new Date()),
      service.runRefundReversals(new Date()),
    ]);
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'reverse').map((t) => t.points)).toEqual([-40, -60]);
  });

  it('QA-8 P3-1: a delivery-fee-only refund reverses no food points; the rest still reverses in full', async () => {
    const { db, service } = await earned({
      pricing: { subtotal: 600, discountAmount: 0, deliveryFee: 40, total: 640 },
    });
    expect(account(db).points).toBe(600);

    refund(db, 40); // the delivery fee only
    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(0);
    expect(account(db).points).toBe(600);

    refund(db, 300); // half the food
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(300);

    refund(db, 300); // the rest: fully refunded
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(0);
    expect(account(db).lifetimePoints).toBe(0);
  });

  it('QA-8 P3-1: the fee share includes its GST, and gives no redeemed points back', async () => {
    const { db, service } = await earned({
      pricing: {
        subtotal: 600,
        discountAmount: 0,
        deliveryFee: 40,
        deliveryFeeTax: 7.2,
        total: 677.2,
      },
    });
    const before = account(db).points;
    refund(db, 47.2);
    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(0);
    expect(ledger(db, 'redeem_release')).toHaveLength(0);
    expect(account(db).points).toBe(before);
  });

  it('ignores pending and failed refunds; a pending refund reverses once completed', async () => {
    const { db, service } = await earned();
    const pending = refund(db, 100, 'pending');
    refund(db, 100, 'failed');

    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(0);
    expect(account(db).points).toBe(100);

    await db.client.refund.updateMany({
      where: { id: pending.id },
      data: { status: 'completed' },
    });
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'reverse')).toHaveLength(1);
  });

  it('a shortfall is not claimed twice: lifetime docks exactly the earn (review item 4)', async () => {
    const { db, service } = await earned();
    account(db).lifetimePoints = 1000;
    account(db).points = 0; // the customer spent everything

    refund(db, 50);
    await service.runRefundReversals(new Date());
    expect(account(db).lifetimePoints).toBe(950);

    refund(db, 50); // now 100% refunded
    await service.runRefundReversals(new Date());
    expect(account(db).lifetimePoints).toBe(900);
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'reverse').map((t) => t.claimedPoints)).toEqual([50, 50]);
  });

  it('after the earn expired, a refund does not take from newer credits (review item 5)', async () => {
    const { db, service } = await earned();
    const acct = account(db);
    ledger(db, 'earn')[0].expiresAt = new Date(Date.now() - 1000);
    db.insert('loyaltyTransaction', {
      loyaltyAccountId: acct.id,
      restaurantId: 'r-1',
      type: 'adjust',
      points: 50,
      balance: 150,
      description: 'newer credit',
    });
    acct.points = 150;

    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(50);

    refund(db, 100);
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(50); // the newer 50 is untouched
    expect(ledger(db, 'reverse')[0].points).toBe(0);
  });

  it('never drives the balance negative when the points were already spent', async () => {
    const { db, service } = await earned();
    account(db).points = 20; // 80 of the 100 spent
    await service.reversePointsForOrder('r-1', 'o-1', 'refunded');
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'reverse')[0].points).toBe(-20);
    expect(ledger(db, 'reverse')[0].claimedPoints).toBe(100);
  });

  it('a full refund after a cancel reversal takes nothing more', async () => {
    const { db, service } = await earned();
    await service.reversePointsForOrder('r-1', 'o-1', 'cancelled');
    refund(db, 100);
    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(1);
    expect(account(db).points).toBe(0);
  });

  it('is tenant-scoped: another business cannot reverse this order', async () => {
    const { db, service } = await earned();
    await expect(
      service.reversePointsForOrder('r-2', 'o-1', 'cancelled'),
    ).resolves.toBeNull();
    expect(account(db).points).toBe(100);
  });

  it('a refund made before completion is netted off when the order completes (round 2 item 1)', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1', {
      status: 'active',
      pricing: { subtotal: 1000, discountAmount: 0, total: 1000 },
    });
    refund(db, 400);
    await service.runRefundReversals(new Date()); // no earn yet: nothing to do
    expect(ledger(db, 'reverse')).toHaveLength(0);

    db.tables.order[0].status = 'completed';
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(account(db).points).toBe(600);

    await service.runRefundReversals(new Date());
    await service.runRefundReversals(new Date(), 30, 500, { fullWindow: true });
    expect(account(db).points).toBe(600);
    expect(ledger(db, 'reverse')).toHaveLength(1);
  });

  it('pages through refunds and only re-reads what changed since the last run (review item 8)', async () => {
    const { db, service } = setup();
    for (let i = 0; i < 5; i++) {
      seedOrder(db, `p-${i}`);
      await service.awardPointsForOrder('r-1', 'c-1', `p-${i}`);
      refund(db, 100, 'completed', `p-${i}`);
    }
    await service.runRefundReversals(new Date(), 30, 2);
    expect(ledger(db, 'reverse')).toHaveLength(5);
    expect(account(db).points).toBe(0);

    seedOrder(db, 'old');
    await service.awardPointsForOrder('r-1', 'c-1', 'old');
    const old = refund(db, 100, 'completed', 'old');
    old.updatedAt = new Date(Date.now() - 60 * 60 * 1000);
    const earnedOld = account(db).points;
    expect(earnedOld).toBeGreaterThan(0);
    await service.runRefundReversals(new Date(), 30, 2);
    expect(ledger(db, 'reverse')).toHaveLength(5);
    expect(account(db).points).toBe(earnedOld);

    old.updatedAt = new Date();
    await service.runRefundReversals(new Date(), 30, 2);
    expect(ledger(db, 'reverse')).toHaveLength(6);
    expect(account(db).points).toBe(0);
  });

  it('caps the incremental window at the lookback, logs a failing order, and keeps retrying it (round 2 item 4)', async () => {
    const { db, service } = await earned();
    refund(db, 100);
    const findMany = jest.spyOn(db.client.refund, 'findMany');
    const error = jest.spyOn(Logger.prototype, 'error');
    const fail = jest
      .spyOn(service, 'settleRefundsTx')
      .mockRejectedValue(new Error('boom'));

    (service as unknown as { refundCursor: Date }).refundCursor = new Date(
      Date.now() - 90 * DAY,
    );
    const now = new Date();
    await service.runRefundReversals(now);
    const gte: Date = (findMany.mock.calls[0][0] as any).where.updatedAt.gte;
    expect(gte.getTime()).toBeGreaterThanOrEqual(now.getTime() - 30 * DAY);
    expect(error.mock.calls.some(([msg]) => String(msg).includes('o-1'))).toBe(
      true,
    );
    expect(account(db).points).toBe(100);

    // The failure held the cursor, so the next pass retries and succeeds.
    fail.mockRestore();
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(0);
    findMany.mockRestore();
  });

  it('the nightly sweep reconciles refunds the incremental cursor has passed (round 2 item 4)', async () => {
    const { db, service } = await earned();
    await service.runRefundReversals(new Date()); // cursor = now
    const late = refund(db, 100);
    late.updatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000); // behind the cursor
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(100);

    await service.sweepRefundReversals();
    expect(account(db).points).toBe(0);
  });
});

// ─────────────────────────── referrals ───────────────────────────

describe('referrals (CUS-23)', () => {
  const managerUp = [
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  ];

  it.each(['generateReferral', 'completeReferral'] as const)(
    '%s requires MANAGER or above',
    (method) => {
      const roles = Reflect.getMetadata(
        BUSINESS_ROLES_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method -- read as metadata only, never called
        LoyaltyController.prototype[method],
      );
      expect(roles).toEqual(managerUp);
      expect(roles).not.toContain(USER_ROLES.STAFF);
    },
  );

  it('two concurrent completions award once', async () => {
    const { db, service } = setup();
    const ref = await service.generateReferralCode('r-1', 'c-1');

    const settled = await Promise.allSettled([
      service.processReferral('r-1', ref.referralCode, 'c-2'),
      service.processReferral('r-1', ref.referralCode, 'c-2'),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(account(db, 'c-1').points).toBe(100);
    expect(account(db, 'c-2').points).toBe(50);
    expect(ledger(db, 'earn').map((t) => t.sourceType)).toEqual([
      'referral',
      'referral',
    ]);
  });

  it('a customer can only be referred once, whatever the code', async () => {
    const { db, service } = setup();
    const a = await service.generateReferralCode('r-1', 'c-1');
    const b = await service.generateReferralCode('r-1', 'c-3');
    await service.processReferral('r-1', a.referralCode, 'c-2');
    await expect(
      service.processReferral('r-1', b.referralCode, 'c-2'),
    ).rejects.toMatchObject({ status: 400 });
    expect(account(db, 'c-2').points).toBe(50);
  });

  it("is tenant-scoped: another business's code is not found", async () => {
    const { service } = setup();
    const ref = await service.generateReferralCode('r-1', 'c-1');
    await expect(
      service.processReferral('r-2', ref.referralCode, 'x-1'),
    ).rejects.toThrow(/not found/i);
  });

  it('refuses with LOYALTY_DISABLED while the programme is off', async () => {
    const { db, service } = setup();
    const ref = await service.generateReferralCode('r-1', 'c-1');
    db.tables.restaurant.find((r) => r.id === 'r-1').settings.loyalty.enabled =
      false;
    const err = await rejectionOf(
      service.processReferral('r-1', ref.referralCode, 'c-2'),
    );
    expect(err.getResponse()).toMatchObject({ code: 'LOYALTY_DISABLED' });
    expect(ledger(db)).toHaveLength(0);
  });
});

// ─────────────────────────── settings DTO ───────────────────────────

describe('UpdateLoyaltySettingsDto rate precision (round 2 item 3)', () => {
  const errorsFor = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(UpdateLoyaltySettingsDto, body))).length;

  it('accepts sensible rates and redemption settings', async () => {
    await expect(
      errorsFor({
        pointsPerUnit: 1.25,
        redemptionRate: 0.1,
        redemption: { enabled: true, maxPctOfBill: 50, oncePerDay: true },
      }),
    ).resolves.toBe(0);
  });

  it.each([
    [{ pointsPerUnit: 1.23456 }],
    [{ pointsPerUnit: 20000 }],
    [{ pointsPerUnit: -1 }],
    [{ redemptionRate: 0.123456 }],
    [{ redemption: { maxPctOfBill: 0 } }],
    [{ redemption: { maxPctOfBill: 101 } }],
    [{ redemption: { maxPctOfBill: 33.5 } }],
  ])('rejects %j', async (body) => {
    await expect(errorsFor(body)).resolves.toBeGreaterThan(0);
  });
});
