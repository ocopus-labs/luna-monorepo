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
    business: [
      seedBusiness('biz-1', 'u-owner'),
      seedBusiness('biz-2', 'u-owner'),
      seedBusiness('biz-3', 'u-other'),
    ],
  });
  const service = new SubscriptionService(db as any, {} as any);
  const start = (businessId: string, ownerId = 'u-owner', gstin?: string) =>
    db.$transaction((tx: any) =>
      service.startBusinessPlan(tx, { businessId, ownerId, gstin, now: NOW }),
    );
  const live = (id: string) =>
    db.tables.subscription.filter(
      (s: any) =>
        s.businessId === id &&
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
      businessId: 'biz-1',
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
    t.db.tables.business[0].enabledFeatures = ['pos', 'orders', 'kds'];
    const later = new Date(NOW.getTime() + 15 * DAY);
    await expect(t.service.handleLapses(later)).resolves.toBe(1);
    expect(t.live('biz-1')).toEqual([
      expect.objectContaining({ source: 'free' }),
    ]);
    expect(t.db.tables.trialGrant[0]).toMatchObject({ endReason: 'ended' });
    expect(t.db.tables.business[0].featureGraceExpiresAt.getTime()).toBe(
      later.getTime() + 7 * DAY,
    );
  });

  it('comp end → Free row; a comp still running is left alone', async () => {
    const t = setup();
    t.db.tables.subscription.push(
      {
        id: 'c1',
        businessId: 'biz-1',
        billingUserId: 'u-owner',
        planId: 'plan-pro',
        status: 'active',
        source: 'comp',
        compUntil: new Date(NOW.getTime() - 1),
        createdAt: NOW,
      },
      {
        id: 'c2',
        businessId: 'biz-2',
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
      businessId: 'biz-1',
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

  it('Starter keeps QR ordering, every pick and (pricing v4) KDS but drops Growth features', () => {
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
      'kds',
    ]);
  });

  it('pricing v4: a dropped full feature leaves its lite half on (Growth to Starter keeps the stock screens)', () => {
    const kept = SubscriptionService.featuresWithinTier(
      biz(['pos', 'inventory', 'loyalty']),
      'STARTER',
    );
    // `inventory` goes, `simple-stock` (which it covered) stays on. Loyalty
    // has no built lite half yet (PV4-7), so nothing replaces it.
    expect(kept).toEqual(['pos', 'simple-stock']);
    // Nothing dropped: nothing added.
    expect(
      SubscriptionService.featuresWithinTier(
        biz(['pos', 'inventory']),
        'GROWTH',
      ),
    ).toEqual(['pos', 'inventory']);
  });

  it('pricing v4 L2: exceedsTier compares sets (a swapped lite half is still over the tier)', () => {
    // inventory → simple-stock keeps the count at 2, but inventory is lost.
    expect(
      SubscriptionService.exceedsTier(biz(['pos', 'inventory']), 'STARTER'),
    ).toBe(true);
    expect(
      SubscriptionService.exceedsTier(biz(['pos', 'simple-stock']), 'STARTER'),
    ).toBe(false);
  });

  it('pricing v4: a retail business moving to Free keeps simple stock', () => {
    const kept = SubscriptionService.featuresWithinTier(
      { type: 'retail', enabledFeatures: ['pos', 'menu', 'inventory'] },
      'FREE',
    );
    expect(kept).toEqual(['pos', 'menu', 'simple-stock']);
  });

  it('Growth keeps inventory, loyalty, KDS and the assistant taster; Pro adds campaigns', () => {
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
      'ai-assistant',
    ]);
    expect(
      SubscriptionService.featuresWithinTier(biz(on), 'STARTER'),
    ).not.toContain('ai-assistant');
    expect(SubscriptionService.exceedsTier(biz(on), 'PRO')).toBe(false);
  });
});

/**
 * Pricing v3 P1: online ordering and reviews are default-on for food types
 * although they are STARTER. They are `planDecides` toggles: the gate (P4)
 * checks the plan at request time, so the trim and grace must leave them on,
 * and must not change anything else a Free business has switched on.
 */
describe('features within a tier: pricing v3 default-on toggles', () => {
  const biz = (enabledFeatures: string[], type = 'restaurant') => ({
    type,
    enabledFeatures,
  });

  it('a new Free restaurant (core + defaults) is within Free: no grace, no trim', () => {
    const created = [
      'pos',
      'orders',
      'customers',
      'analytics',
      'tables',
      'menu',
      'online-ordering',
      'reviews',
    ];
    expect(SubscriptionService.exceedsTier(biz(created), 'FREE')).toBe(false);
    expect(
      SubscriptionService.featuresWithinTier(biz(created), 'FREE'),
    ).toEqual(created);
  });

  it('a Free business without the new slugs keeps exactly what it had', () => {
    // An existing business from before v3: nothing new appears, nothing goes.
    const existing = [
      'pos',
      'orders',
      'customers',
      'analytics',
      'tables',
      'menu',
      'team',
      'expenses',
      'coupons',
    ];
    expect(
      SubscriptionService.featuresWithinTier(biz(existing), 'FREE'),
    ).toEqual(existing);
    expect(SubscriptionService.exceedsTier(biz(existing), 'FREE')).toBe(false);
  });

  it('a trial lapsing to Free keeps the guest channels and drops only what it did before', () => {
    const onTrial = [
      'pos',
      'orders',
      'tables',
      'menu',
      'online-ordering',
      'reviews',
      'reservations',
      'online-bookings',
      'qr-ordering',
      'kds',
      'expenses',
      'coupons',
    ];
    expect(
      SubscriptionService.featuresWithinTier(biz(onTrial), 'FREE'),
    ).toEqual([
      'pos',
      'orders',
      'tables',
      'menu',
      'online-ordering',
      'reviews',
      'reservations',
      'online-bookings',
      'expenses',
    ]);
  });

  it('the guest channels on their own never open grace', () => {
    expect(
      SubscriptionService.exceedsTier(
        biz(['pos', 'menu', 'online-ordering', 'reviews', 'online-bookings']),
        'FREE',
      ),
    ).toBe(false);
  });

  it('a type that does not offer a guest channel still loses it', () => {
    // planDecides keeps only what the type offers; a salon never had it.
    expect(
      SubscriptionService.featuresWithinTier(
        biz(['pos', 'online-ordering'], 'salon'),
        'PRO',
      ),
    ).toEqual(['pos']);
  });

  it('plan-only slugs are never kept even if a bad row holds them', () => {
    expect(
      SubscriptionService.featuresWithinTier(
        biz(['pos', 'white-label', 'attendance']),
        'ENTERPRISE',
      ),
    ).toEqual(['pos']);
  });
});

describe('feature grants (pricing v3 §2.2)', () => {
  const grant = (over: Record<string, unknown>) => ({
    id: `g-${String(over.slug)}`,
    businessId: 'biz-1',
    source: 'comp',
    expiresAt: new Date(NOW.getTime() + 30 * DAY),
    endedAt: null,
    endReason: null,
    createdAt: NOW,
    ...over,
  });

  it('the trim keeps a granted feature and everything a tier grant reaches', () => {
    const biz = {
      type: 'restaurant',
      enabledFeatures: ['pos', 'orders', 'kds'],
    };
    expect(SubscriptionService.featuresWithinTier(biz, 'FREE')).not.toContain(
      'kds',
    );
    expect(
      SubscriptionService.featuresWithinTier(biz, 'FREE', ['kds']),
    ).toContain('kds');
    expect(
      SubscriptionService.featuresWithinTier(biz, 'FREE', ['tier:GROWTH']),
    ).toContain('kds');
    expect(SubscriptionService.exceedsTier(biz, 'FREE', ['tier:PRO'])).toBe(
      false,
    );
  });

  it('a trial lapsing to Free with a live tier:PRO comp opens no grace', async () => {
    const t = setup();
    await t.start('biz-1');
    t.db.tables.business[0].enabledFeatures = ['pos', 'orders', 'kds'];
    t.db.tables.businessFeatureGrant.push(
      grant({
        slug: 'tier:PRO',
        expiresAt: new Date(NOW.getTime() + 180 * DAY),
      }),
    );
    await t.service.handleLapses(new Date(NOW.getTime() + 15 * DAY));
    expect(t.live('biz-1')).toEqual([
      expect.objectContaining({ source: 'free' }),
    ]);
    expect(t.db.tables.business[0].featureGraceExpiresAt).toBeNull();
    // ...and the business still resolves to Pro while the comp lasts.
    const e = await t.service.getEntitlement(
      'biz-1',
      new Date(NOW.getTime() + 15 * DAY),
    );
    expect(e.tier).toBe('PRO');
    expect(e.grantedTier).toBe('PRO');
  });

  it('expiry: ends the grant once, opens grace for what it gave, leaves live ones', async () => {
    const t = setup();
    await t.db.$transaction((tx: any) =>
      t.service.createFreeRow(tx, 'biz-1', 'u-owner', null),
    );
    t.db.tables.business[0].enabledFeatures = ['pos', 'orders', 'kds'];
    const end = new Date(NOW.getTime() + 30 * DAY);
    t.db.tables.businessFeatureGrant.push(
      grant({ slug: 'kds', expiresAt: end }),
      grant({
        id: 'g-other-biz',
        businessId: 'biz-3',
        slug: 'kds',
        expiresAt: new Date(NOW.getTime() + 300 * DAY),
      }),
    );
    // Live: no grace, KDS granted.
    expect((await t.service.getEntitlement('biz-1', NOW)).grants).toEqual([
      'kds',
    ]);
    expect(await t.service.handleExpiredGrants(NOW)).toBe(0);

    const later = new Date(end.getTime() + 60_000);
    expect((await t.service.getEntitlement('biz-1', later)).grants).toEqual([]);
    await expect(t.service.handleExpiredGrants(later)).resolves.toBe(1);
    const [ended, other] = t.db.tables.businessFeatureGrant;
    expect(ended).toMatchObject({ endedAt: later, endReason: 'expired' });
    expect(other.endedAt).toBeNull();
    expect(t.db.tables.business[0].featureGraceExpiresAt.getTime()).toBe(
      later.getTime() + 7 * DAY,
    );
    // Idempotent.
    await expect(t.service.handleExpiredGrants(later)).resolves.toBe(0);
  });

  it('checkBusinessFeatureAccess honours a grant', async () => {
    const t = setup();
    await t.db.$transaction((tx: any) =>
      t.service.createFreeRow(tx, 'biz-1', 'u-owner', null),
    );
    await expect(
      t.service.checkBusinessFeatureAccess('biz-1', 'lanHub'),
    ).resolves.toBe(false);
    t.db.tables.businessFeatureGrant.push(
      grant({ slug: 'lan-hub', expiresAt: new Date(Date.now() + 30 * DAY) }),
    );
    await expect(
      t.service.checkBusinessFeatureAccess('biz-1', 'lanHub'),
    ).resolves.toBe(true);
  });

  it('pricing v4: Growth or above (plan or tier grant) founds a company; a coverage grant does not', async () => {
    const t = setup();
    await t.db.$transaction((tx: any) =>
      t.service.createFreeRow(tx, 'biz-1', 'u-owner', null),
    );
    await expect(
      t.service.checkMultiLocationAccess('u-owner'),
    ).resolves.toMatchObject({ allowed: false });
    // A bare coverage grant keeps an outlet covered, never founds a brand.
    t.db.tables.businessFeatureGrant.push(
      grant({ slug: 'franchise', expiresAt: new Date(Date.now() + 30 * DAY) }),
      grant({ slug: 'company', expiresAt: new Date(Date.now() + 30 * DAY) }),
    );
    await expect(
      t.service.checkMultiLocationAccess('u-owner'),
    ).resolves.toMatchObject({ allowed: false });
    t.db.tables.businessFeatureGrant.push(
      grant({
        slug: 'tier:STARTER',
        expiresAt: new Date(Date.now() + 30 * DAY),
      }),
    );
    await expect(
      t.service.checkMultiLocationAccess('u-owner'),
    ).resolves.toMatchObject({ allowed: false });
    // The design partners' tier:PRO comp is enough (Pro is above Growth).
    t.db.tables.businessFeatureGrant.push(
      grant({ slug: 'tier:PRO', expiresAt: new Date(Date.now() + 30 * DAY) }),
    );
    await expect(
      t.service.checkMultiLocationAccess('u-owner'),
    ).resolves.toEqual({ allowed: true });
    // Another owner's grant never counts.
    await expect(
      t.service.checkMultiLocationAccess('u-other'),
    ).resolves.toMatchObject({ allowed: false });
  });
});
