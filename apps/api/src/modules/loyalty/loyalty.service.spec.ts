/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access -- rows from the schemaless fake db are untyped */
import 'reflect-metadata';
import { BadRequestException, Logger } from '@nestjs/common';
import { LoyaltyService, computeEarnPoints } from './loyalty.service';
import { LoyaltyOrderListener } from './loyalty-order.listener';
import { LoyaltyController } from './loyalty.controller';
import { UpdateLoyaltySettingsDto } from './dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import type { LoyaltySettings } from './interfaces';
import {
  createFakeLoyaltyDb,
  type FakeLoyaltyDb,
} from '../../../test/helpers/fake-loyalty-db';

const DAY = 24 * 60 * 60 * 1000;

function setup(
  loyalty: Partial<LoyaltySettings> = {},
  timezone = 'UTC',
): { db: FakeLoyaltyDb; service: LoyaltyService } {
  const db = createFakeLoyaltyDb();
  for (const id of ['r-1', 'r-2']) {
    db.insert('restaurant', {
      id,
      timezone,
      settings: {
        loyalty: {
          enabled: true,
          pointsPerUnit: 1,
          minimumRedemption: 1,
          ...loyalty,
        },
      },
    });
  }
  db.insert('customer', { id: 'c-1', restaurantId: 'r-1' });
  db.insert('customer', { id: 'c-2', restaurantId: 'r-1' });
  db.insert('customer', { id: 'c-3', restaurantId: 'r-1' });
  db.insert('customer', { id: 'x-1', restaurantId: 'r-2' });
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

beforeAll(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterAll(() => jest.restoreAllMocks());

// ─────────────────────────── 1. earn idempotency ───────────────────────────

describe('awardPointsForOrder (INF-08 / CUS-11)', () => {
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

  it('earns on the subtotal net of discounts', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1', {
      pricing: { subtotal: 100, discountAmount: 30, total: 70 },
    });
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(account(db).points).toBe(70);
  });

  it('never credits a customer the order does not belong to', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1', { customerId: 'c-1' });
    await expect(
      service.awardPointsForOrder('r-1', 'c-2', 'o-1'),
    ).resolves.toBeNull();
    expect(ledger(db)).toHaveLength(0);
  });

  it('does not award a cancelled order', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1', { status: 'cancelled' });
    await expect(
      service.awardPointsForOrder('r-1', 'c-1', 'o-1'),
    ).resolves.toBeNull();
  });
});

// ─────────────────────────── 2. atomic redemption ──────────────────────────

describe('redeemPoints (CUS-10)', () => {
  it('two concurrent redemptions of the full balance: one succeeds, balance stays >= 0', async () => {
    const { db, service } = setup();
    await service.getAccount('r-1', 'c-1');
    account(db).points = 100;

    const settled = await Promise.allSettled([
      service.redeemPoints('r-1', 'c-1', 100),
      service.redeemPoints('r-1', 'c-1', 100),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    const rejected = settled.find((s) => s.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(BadRequestException);
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'redeem')).toHaveLength(1);
  });

  it('interleaved earns and redeems lose no update (balance = start + earned - spent)', async () => {
    const { db, service } = setup();
    await service.getAccount('r-1', 'c-1');
    account(db).points = 300;

    // Start each operation a different number of event-loop turns late, so
    // every earn's read/write window overlaps several redeems' windows.
    const later = async <T>(turns: number, fn: () => Promise<T>) => {
      for (let i = 0; i < turns; i++) {
        await new Promise((r) => setImmediate(r));
      }
      return fn();
    };
    const ops: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i++) {
      seedOrder(db, `o-${i}`);
      ops.push(
        later(i, () => service.awardPointsForOrder('r-1', 'c-1', `o-${i}`)),
      );
      ops.push(later(i * 2 + 1, () => service.redeemPoints('r-1', 'c-1', 10)));
    }
    await Promise.all(ops);

    expect(account(db).points).toBe(300 + 6 * 100 - 6 * 10);
    expect(account(db).lifetimePoints).toBe(600);
  });

  it('a negative adjustment cannot overdraw under concurrency', async () => {
    const { db, service } = setup();
    await service.getAccount('r-1', 'c-1');
    account(db).points = 60;

    const settled = await Promise.allSettled([
      service.adjustPoints('r-1', 'c-1', -50, 'fix', 'u-1'),
      service.adjustPoints('r-1', 'c-1', -50, 'fix', 'u-1'),
    ]);

    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(account(db).points).toBe(10);
  });
});

// ─────────────────────────── 3. expiry ──────────────────────────────────────

describe('points expiry (CUS-22)', () => {
  it('sets expiresAt on earn when the program has pointsExpiryDays', async () => {
    const { db, service } = setup({ pointsExpiryDays: 30 }, 'Asia/Kolkata');
    seedOrder(db, 'o-1');
    const before = Date.now();
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    const expiresAt: Date = ledger(db, 'earn')[0].expiresAt;
    expect(expiresAt).toBeInstanceOf(Date);
    expect(expiresAt.getTime() - before).toBeGreaterThan(29.9 * DAY);
    expect(expiresAt.getTime() - before).toBeLessThan(30.1 * DAY);
  });

  it('leaves expiry disabled by default, and the cron is a no-op', async () => {
    const { db, service } = setup();
    seedOrder(db, 'o-1');
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(ledger(db, 'earn')[0].expiresAt).toBeNull();

    await service.expirePoints();
    expect(account(db).points).toBe(100);
    expect(ledger(db, 'expire')).toHaveLength(0);
  });

  /** Seed an account with explicit credits and a balance. */
  async function seedCredits(
    credits: Array<{ points: number; expiresAt: Date | null; type?: string }>,
    balance: number,
  ) {
    const ctx = setup();
    const acct = await ctx.service.getAccount('r-1', 'c-1');
    for (const c of credits) {
      ctx.db.insert('loyaltyTransaction', {
        loyaltyAccountId: acct.id,
        type: c.type ?? 'earn',
        points: c.points,
        balance: 0,
        description: 'seed',
        expiresAt: c.expiresAt,
      });
    }
    account(ctx.db).points = balance;
    return ctx;
  }

  const past = new Date(Date.now() - DAY);
  const future = new Date(Date.now() + 10 * DAY);

  it('two due 80-pt credits on a 100 balance expire 100, never going negative', async () => {
    // 160 earned, 60 already spent (FIFO: from the oldest credit).
    const { db, service } = await seedCredits(
      [
        { points: 80, expiresAt: past },
        { points: 80, expiresAt: past },
      ],
      100,
    );

    await service.runPointsExpiry(new Date());

    expect(account(db).points).toBe(0);
    const expired = ledger(db, 'expire').map((t) => t.points);
    expect(expired).toEqual([-20, -80]);
    expect(ledger(db, 'earn').every((t) => t.expired)).toBe(true);
  });

  it('does not expire points that were already redeemed', async () => {
    const { db, service } = await seedCredits(
      [{ points: 100, expiresAt: past }],
      0,
    );
    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'expire')).toHaveLength(0);
    expect(ledger(db, 'earn')[0].expired).toBe(true);
  });

  it('expires only the unspent remainder of the due credit, keeping newer credits', async () => {
    // 100 (due) + 50 (not due) earned, 30 spent → balance 120 = 70 old + 50 new.
    const { db, service } = await seedCredits(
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

  it('skips programs that are disabled, and expires once re-enabled (review item 9)', async () => {
    const { db, service } = await seedCredits(
      [{ points: 100, expiresAt: past }],
      100,
    );
    const r = db.tables.restaurant.find((x) => x.id === 'r-1');
    r.settings.loyalty.enabled = false;
    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(100);
    expect(ledger(db, 'earn')[0].expired).toBe(false);

    r.settings.loyalty.enabled = true;
    await service.runPointsExpiry(new Date());
    expect(account(db).points).toBe(0);
  });

  it('two concurrent runs deduct once, and a re-run is a no-op', async () => {
    const { db, service } = await seedCredits(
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
  });
});

// ─────────────────────────── 4. reversals ───────────────────────────────────

describe('point reversal on cancel / refund', () => {
  async function earned(over: Record<string, any> = {}) {
    const ctx = setup();
    seedOrder(ctx.db, 'o-1', over);
    await ctx.service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    return ctx;
  }

  it('a cancellation event reverses the earn exactly once, even if duplicated', async () => {
    const { db, service } = await earned();
    const listener = new LoyaltyOrderListener(service);
    const event = new OrderStatusChangedEvent(
      'r-1',
      'o-1',
      'completed',
      'cancelled',
      {},
    );

    await Promise.all([
      listener.handleOrderStatusChanged(event),
      listener.handleOrderStatusChanged(event),
    ]);
    await listener.handleOrderStatusChanged(event);

    expect(ledger(db, 'reverse')).toHaveLength(1);
    expect(account(db).points).toBe(0);
    expect(account(db).lifetimePoints).toBe(0);
  });

  it('ignores non-cancel status changes', async () => {
    const { db, service } = await earned();
    await new LoyaltyOrderListener(service).handleOrderStatusChanged(
      new OrderStatusChangedEvent('r-1', 'o-1', 'ready', 'serving', {}),
    );
    expect(ledger(db, 'reverse')).toHaveLength(0);
  });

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

  it('ignores pending and failed refunds; a pending refund reverses once completed', async () => {
    const { db, service } = await earned();
    const pending = refund(db, 100, 'pending');
    refund(db, 100, 'failed');

    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(0);
    expect(account(db).points).toBe(100);

    // The gateway confirms: pending -> completed (bumps updatedAt).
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
    account(db).points = 0; // customer spent everything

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
    const earn = ledger(db, 'earn')[0];
    earn.expiresAt = new Date(Date.now() - 1000);
    db.insert('loyaltyTransaction', {
      loyaltyAccountId: acct.id,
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

    // A refund last written well before the cursor is not rescanned (the
    // 30-day window applies only to the first run after start-up)...
    seedOrder(db, 'old');
    await service.awardPointsForOrder('r-1', 'c-1', 'old');
    const old = refund(db, 100, 'completed', 'old');
    old.updatedAt = new Date(Date.now() - 60 * 60 * 1000);
    const earnedOld = account(db).points;
    expect(earnedOld).toBeGreaterThan(0);
    await service.runRefundReversals(new Date(), 30, 2);
    expect(ledger(db, 'reverse')).toHaveLength(5);
    expect(account(db).points).toBe(earnedOld);

    // ...but it is picked up as soon as it is written again.
    old.updatedAt = new Date();
    await service.runRefundReversals(new Date(), 30, 2);
    expect(ledger(db, 'reverse')).toHaveLength(6);
    expect(account(db).points).toBe(0);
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

    // Later passes don't reverse it again.
    await service.runRefundReversals(new Date());
    await service.runRefundReversals(new Date(), 30, 500, { fullWindow: true });
    expect(account(db).points).toBe(600);
    expect(ledger(db, 'reverse')).toHaveLength(1);
  });

  it('caps the incremental window at the lookback, logs a failing order, and keeps retrying it (round 2 item 4)', async () => {
    const { db, service } = await earned();
    refund(db, 100);
    const findMany = jest.spyOn(db.client.refund, 'findMany');
    const error = jest.spyOn(Logger.prototype, 'error');
    const fail = jest
      .spyOn(service, 'reversePointsForRefunds')
      .mockRejectedValue(new Error('boom'));

    // A cursor pinned 90 days back (a long-failing order) is capped at 30.
    (service as unknown as { refundCursor: Date }).refundCursor = new Date(
      Date.now() - 90 * DAY,
    );
    const now = new Date();
    await service.runRefundReversals(now);
    const gte: Date = (findMany.mock.calls[0][0] as any).where.updatedAt.gte;
    expect(gte.getTime()).toBeGreaterThanOrEqual(now.getTime() - 30 * DAY);
    expect(error.mock.calls.some(([m]) => String(m).includes('o-1'))).toBe(
      true,
    );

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
    late.updatedAt = new Date(Date.now() - 2 * 60 * 60 * 1000); // behind cursor
    await service.runRefundReversals(new Date());
    expect(account(db).points).toBe(100);

    await service.sweepRefundReversals();
    expect(account(db).points).toBe(0);
  });

  it('a full refund after a cancel reversal takes nothing more', async () => {
    const { db, service } = await earned();
    await service.reversePointsForOrder('r-1', 'o-1', 'cancelled');
    refund(db, 100);
    await service.runRefundReversals(new Date());
    expect(ledger(db, 'reverse')).toHaveLength(1);
    expect(account(db).points).toBe(0);
  });

  it('never drives the balance negative when the points were already spent', async () => {
    const { db, service } = await earned();
    await service.redeemPoints('r-1', 'c-1', 80);
    await service.reversePointsForOrder('r-1', 'o-1', 'refunded');
    expect(account(db).points).toBe(0);
    expect(ledger(db, 'reverse')[0].points).toBe(-20);
  });

  it('is tenant-scoped: another business cannot reverse this order', async () => {
    const { db, service } = await earned();
    await expect(
      service.reversePointsForOrder('r-2', 'o-1', 'cancelled'),
    ).resolves.toBeNull();
    expect(account(db).points).toBe(100);
  });
});

// ─────────────────────────── 5. monthly tier cron ───────────────────────────

describe('evaluateAllTiers', () => {
  async function withTiers() {
    const ctx = setup();
    const silver = ctx.db.insert('loyaltyTier', {
      restaurantId: 'r-1',
      name: 'Silver',
      minPoints: 500,
      sortOrder: 1,
    });
    const gold = ctx.db.insert('loyaltyTier', {
      restaurantId: 'r-1',
      name: 'Gold',
      minPoints: 2000,
      sortOrder: 2,
    });
    await ctx.service.getAccount('r-1', 'c-1');
    return { ...ctx, silver, gold };
  }

  it('is idempotent: a second run in the same month writes nothing', async () => {
    const { db, service, gold } = await withTiers();
    account(db).lifetimePoints = 2500;

    await service.evaluateAllTiers();
    expect(account(db).tierId).toBe(gold.id);
    const writes = db.calls['loyaltyAccount.updateMany'] ?? 0;

    await service.evaluateAllTiers();
    expect(db.calls['loyaltyAccount.updateMany'] ?? 0).toBe(writes);
    expect(account(db).tierId).toBe(gold.id);
    expect(account(db).points).toBe(0); // tiering never touches the balance
  });

  it('never downgrades, even when nothing qualifies any more', async () => {
    const { db, service, gold } = await withTiers();
    account(db).tierId = gold.id;
    account(db).tier = 'gold';
    account(db).lifetimePoints = 100; // e.g. after refund reversals

    await service.evaluateAllTiers();
    expect(account(db).tierId).toBe(gold.id);
  });
});

// ─────────────────────────── 7. referrals ───────────────────────────────────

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
        LoyaltyController.prototype[method],
      );
      expect(roles).toEqual(managerUp);
      expect(roles).not.toContain(USER_ROLES.STAFF);
      expect(roles).not.toContain(USER_ROLES.VIEWER);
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
  });

  it('a customer can only be referred once, whatever the code', async () => {
    const { db, service } = setup();
    const a = await service.generateReferralCode('r-1', 'c-1');
    const b = await service.generateReferralCode('r-1', 'c-3');
    await service.processReferral('r-1', a.referralCode, 'c-2');
    await expect(
      service.processReferral('r-1', b.referralCode, 'c-2'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(account(db, 'c-2').points).toBe(50);
  });

  it("is tenant-scoped: another business's code is not found", async () => {
    const { service } = setup();
    const ref = await service.generateReferralCode('r-1', 'c-1');
    await expect(
      service.processReferral('r-2', ref.referralCode, 'x-1'),
    ).rejects.toThrow(/not found/i);
  });
});

// ─────────────────────────── earn rounding ──────────────────────────────────

describe('earn rounding (review item 3)', () => {
  it.each([
    [19.99, 1999],
    [4.35, 435],
    [1.15, 115],
    [2.01, 201],
  ])('%p at 100 points per unit earns %p', (amount, points) => {
    expect(computeEarnPoints(amount, 100, 1)).toBe(points);
  });

  it('applies a tier multiplier on exact minor units, flooring the fraction', () => {
    expect(computeEarnPoints(19.99, 100, 1.25)).toBe(2498); // 2498.75
    expect(computeEarnPoints(4.35, 100, 1.5)).toBe(652); // 652.5
    expect(computeEarnPoints(2.01, 100, 2)).toBe(402);
    expect(computeEarnPoints(0, 100, 2)).toBe(0);
  });

  it('awardPointsForOrder uses it end to end', async () => {
    const { db, service } = setup({ pointsPerUnit: 100 });
    seedOrder(db, 'o-1', {
      pricing: { subtotal: 19.99, discountAmount: 0, total: 19.99 },
    });
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(account(db).points).toBe(1999);
  });

  it('with a silver tier multiplier', async () => {
    const { db, service } = setup({ pointsPerUnit: 100 });
    seedOrder(db, 'o-1', {
      pricing: { subtotal: 4.35, discountAmount: 0, total: 4.35 },
    });
    await service.getAccount('r-1', 'c-1');
    account(db).tier = 'silver'; // default multiplier 1.25
    await service.awardPointsForOrder('r-1', 'c-1', 'o-1');
    expect(account(db).points).toBe(543); // 435 * 1.25 = 543.75
  });
});

describe('UpdateLoyaltySettingsDto rate precision (round 2 item 3)', () => {
  const errorsFor = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(UpdateLoyaltySettingsDto, body))).length;

  it('accepts sensible rates', async () => {
    await expect(
      errorsFor({
        pointsPerUnit: 1.25,
        tierMultipliers: { bronze: 1, silver: 1.25, gold: 1.5, platinum: 2 },
      }),
    ).resolves.toBe(0);
  });

  it.each([
    [{ pointsPerUnit: 1.23456 }],
    [{ pointsPerUnit: 20000 }],
    [{ pointsPerUnit: -1 }],
    [
      {
        tierMultipliers: {
          bronze: 1,
          silver: 1.25000001,
          gold: 1.5,
          platinum: 2,
        },
      },
    ],
    [{ tierMultipliers: { bronze: 1, silver: 1.25, gold: 1.5, platinum: 11 } }],
    [
      {
        tierMultipliers: { bronze: 0.5, silver: 1.25, gold: 1.5, platinum: 2 },
      },
    ],
  ])('rejects %j', async (body) => {
    await expect(errorsFor(body)).resolves.toBeGreaterThan(0);
  });
});
