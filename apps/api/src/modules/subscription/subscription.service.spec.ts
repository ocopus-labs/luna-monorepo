import { Logger } from '@nestjs/common';
import { SubscriptionService } from './subscription.service';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * Trials (once per owner, anti-farming) and the time-driven lapses
 * (platform-admin brief §3.5, §4 steps 2, 9, 14). Money path.
 */
const NOW = new Date('2026-10-20T10:00:00Z');
const DAY = 86_400_000;

function setup(
  user: Record<string, unknown> = {
    emailVerified: true,
    createdAt: new Date('2026-01-01'),
  },
) {
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, PLANS.pro],
    user: [
      { id: 'u-owner', ...user },
      { id: 'u-other', emailVerified: true, createdAt: new Date('2026-01-01') },
    ],
    restaurant: [
      seedBusiness('biz-1', 'u-owner'),
      seedBusiness('biz-2', 'u-owner'),
      seedBusiness('biz-3', 'u-other'),
    ],
  });
  const service = new SubscriptionService(db as any, {} as any);
  const start = (restaurantId: string, ownerId = 'u-owner', gstin?: string) =>
    db.$transaction((tx: any) =>
      service.startBusinessPlan(tx, { restaurantId, ownerId, gstin, now: NOW }),
    );
  const live = (id: string) =>
    db.tables.subscription.filter(
      (s: any) =>
        s.restaurantId === id &&
        ['trialing', 'active', 'past_due', 'on_hold'].includes(s.status),
    );
  return { db, service, start, live };
}

beforeEach(() => {
  process.env.BLIND_INDEX_KEY = process.env.BLIND_INDEX_KEY || 'a'.repeat(64);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('trials, once per owner', () => {
  it('the first business gets the 14-day Pro trial', async () => {
    const t = setup();
    await expect(t.start('biz-1')).resolves.toMatchObject({ kind: 'trial' });
    expect(t.live('biz-1')).toEqual([
      expect.objectContaining({
        status: 'trialing',
        source: 'trial',
        planId: 'plan-pro',
      }),
    ]);
    expect(t.live('biz-1')[0].trialEnd.getTime() - NOW.getTime()).toBe(
      14 * DAY,
    );
  });

  it('a second business of the same owner starts on Free with the reason', async () => {
    const t = setup();
    await t.start('biz-1');
    await expect(t.start('biz-2')).resolves.toEqual({
      kind: 'free',
      reason: 'trial_used',
    });
    expect(t.live('biz-2')[0]).toMatchObject({
      source: 'free',
      metadata: { trialIneligibleReason: 'trial_used' },
    });
  });

  it("two businesses created at once can't both win the trial", async () => {
    const t = setup();
    const results = await Promise.all([t.start('biz-1'), t.start('biz-2')]);
    expect(results.filter((r) => r.kind === 'trial')).toHaveLength(1);
    expect(t.db.tables.trialGrant).toHaveLength(1);
    // Each business still has exactly one live row.
    expect(t.live('biz-1')).toHaveLength(1);
    expect(t.live('biz-2')).toHaveLength(1);
  });

  it('a GSTIN that already had a trial on another account gets none', async () => {
    const t = setup();
    await t.start('biz-3', 'u-other', '27AAAAA0000A1Z5');
    await expect(
      t.start('biz-1', 'u-owner', '27aaaaa0000a1z5'),
    ).resolves.toEqual({ kind: 'free', reason: 'gstin_used' });
  });

  it('an unverified account younger than 24 h gets none', async () => {
    const t = setup({
      emailVerified: false,
      createdAt: new Date(NOW.getTime() - 3600_000),
    });
    await expect(t.start('biz-1')).resolves.toEqual({
      kind: 'free',
      reason: 'unverified_new_account',
    });
  });

  it('a GSTIN saved during a trial that another account trialled with ends this trial', async () => {
    const t = setup();
    await t.start('biz-3', 'u-other', '27AAAAA0000A1Z5');
    await t.start('biz-1');
    await expect(
      t.service.bindTrialGstin('biz-1', 'u-owner', '27AAAAA0000A1Z5', NOW),
    ).resolves.toBe('ended');
    expect(t.live('biz-1')[0].source).toBe('free');
    expect(
      t.db.tables.trialGrant.find((g: any) => g.ownerUserId === 'u-owner'),
    ).toMatchObject({ endReason: 'gstin_used' });
  });

  it("ownership transfer ends a trial (the trial is the owner's)", async () => {
    const t = setup();
    await t.start('biz-1');
    await t.service.handleOwnershipTransfer('biz-1', 'u-other', NOW);
    expect(t.live('biz-1')[0].source).toBe('free');
  });

  it('ownership transfer of a paid business schedules cancel at Dodo for the old payer', async () => {
    const t = setup();
    const gw = { setCancelAtPeriodEnd: jest.fn().mockResolvedValue(undefined) };
    const svc = new SubscriptionService(
      t.db as any,
      {} as any,
      undefined,
      gw as any,
    );
    t.db.tables.subscription.push({
      id: 'p',
      restaurantId: 'biz-1',
      billingUserId: 'u-owner',
      planId: 'plan-pro',
      status: 'active',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      cancelAtPeriodEnd: false,
      createdAt: NOW,
    });
    await svc.handleOwnershipTransfer('biz-1', 'u-other', NOW);
    expect(gw.setCancelAtPeriodEnd).toHaveBeenCalledWith('sub_1', true);
    expect(t.db.tables.subscription[0].cancelAtPeriodEnd).toBe(true);
  });
});

describe('lapses (hourly job)', () => {
  it('trial end → Free row, grant ended, grace for PRO features left on', async () => {
    const t = setup();
    await t.start('biz-1');
    t.db.tables.restaurant[0].enabledFeatures = ['pos', 'orders', 'kds'];
    const later = new Date(NOW.getTime() + 15 * DAY);
    await expect(t.service.handleLapses(later)).resolves.toBe(1);
    expect(t.live('biz-1')).toEqual([
      expect.objectContaining({ source: 'free' }),
    ]);
    expect(t.db.tables.trialGrant[0]).toMatchObject({ endReason: 'ended' });
    expect(t.db.tables.restaurant[0].featureGraceExpiresAt.getTime()).toBe(
      later.getTime() + 7 * DAY,
    );
  });

  it('comp end → Free row; a comp still running is left alone', async () => {
    const t = setup();
    t.db.tables.subscription.push(
      {
        id: 'c1',
        restaurantId: 'biz-1',
        billingUserId: 'u-owner',
        planId: 'plan-pro',
        status: 'active',
        source: 'comp',
        compUntil: new Date(NOW.getTime() - 1),
        createdAt: NOW,
      },
      {
        id: 'c2',
        restaurantId: 'biz-2',
        billingUserId: 'u-owner',
        planId: 'plan-pro',
        status: 'active',
        source: 'comp',
        compUntil: new Date(NOW.getTime() + DAY),
        createdAt: NOW,
      },
    );
    await t.service.handleLapses(NOW);
    expect(t.live('biz-1')[0].source).toBe('free');
    expect(t.live('biz-2')[0].id).toBe('c2');
  });

  it('a cancelled Dodo row reaching its period end opens the Free row once', async () => {
    const t = setup();
    t.db.tables.subscription.push({
      id: 'x',
      restaurantId: 'biz-1',
      billingUserId: 'u-owner',
      planId: 'plan-pro',
      status: 'canceled',
      source: 'dodo',
      dodoSubscriptionId: 'sub_1',
      currentPeriodEnd: new Date(NOW.getTime() - 1),
      endedAt: null,
      createdAt: NOW,
    });
    await t.service.handleLapses(NOW);
    await t.service.handleLapses(NOW);
    expect(t.live('biz-1')).toHaveLength(1);
    expect(t.live('biz-1')[0].source).toBe('free');
  });
});

describe('features within a tier', () => {
  it('Free keeps core and up to the free slots; PRO-tier features go', () => {
    const kept = SubscriptionService.featuresWithinTier(
      {
        type: 'restaurant',
        enabledFeatures: [
          'pos',
          'orders',
          'kds',
          'inventory',
          'expenses',
          'loyalty',
          'coupons',
        ],
      },
      'FREE',
    );
    expect(kept).not.toContain('kds');
    expect(kept).toEqual(expect.arrayContaining(['pos', 'orders']));
    expect(
      SubscriptionService.exceedsTier(
        { type: 'restaurant', enabledFeatures: ['pos', 'kds'] },
        'PRO',
      ),
    ).toBe(false);
  });
});

describe('features within a tier: plans v2', () => {
  const biz = (enabledFeatures: string[]) => ({
    type: 'restaurant',
    enabledFeatures,
  });

  it('Free keeps tables/menu/team and the two oldest picks; drops the rest', () => {
    const kept = SubscriptionService.featuresWithinTier(
      biz([
        'pos',
        'orders',
        'tables',
        'menu',
        'team',
        'expenses',
        'qr-ordering',
        'reservations',
        'inventory',
        'coupons',
      ]),
      'FREE',
    );
    expect(kept).toEqual([
      'pos',
      'orders',
      'tables',
      'menu',
      'team',
      'expenses',
      'reservations',
    ]);
  });

  it('Starter keeps QR ordering and every pick but drops Growth features', () => {
    const kept = SubscriptionService.featuresWithinTier(
      biz([
        'pos',
        'qr-ordering',
        'coupons',
        'expenses',
        'reservations',
        'kds',
        'loyalty',
      ]),
      'STARTER',
    );
    expect(kept).toEqual([
      'pos',
      'qr-ordering',
      'coupons',
      'expenses',
      'reservations',
    ]);
  });

  it('Growth keeps inventory, loyalty and KDS; Pro adds campaigns and the assistant', () => {
    const on = [
      'pos',
      'inventory',
      'loyalty',
      'kds',
      'campaigns',
      'ai-assistant',
    ];
    expect(SubscriptionService.featuresWithinTier(biz(on), 'GROWTH')).toEqual([
      'pos',
      'inventory',
      'loyalty',
      'kds',
    ]);
    expect(SubscriptionService.exceedsTier(biz(on), 'PRO')).toBe(false);
  });
});
