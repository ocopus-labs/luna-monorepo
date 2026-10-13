import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  FEATURE_TIERS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  TIER_ORDER,
  can,
  featureGranted,
  getAvailableFeatures,
  grantedFreePicks,
  planSlugToTier,
  tierAtLeast,
  tierRank,
  type FeatureTier,
} from '../src';

/**
 * Plans v2 (pricing-research/RECOMMENDATION.md): FREE < STARTER < GROWTH <
 * PRO < ENTERPRISE, every registry feature's minimum tier, and the Free
 * plan's two module picks. `featureGranted` is the one rule the API guard,
 * the toggles, the expiry trim and the web's `can()` share.
 */

/** The approved mapping. A registry change must update this table on purpose. */
const EXPECTED_TIER: Record<string, FeatureTier> = {
  pos: 'FREE',
  orders: 'FREE',
  customers: 'FREE',
  tables: 'FREE',
  menu: 'FREE',
  team: 'FREE',
  analytics: 'FREE',
  appointments: 'FREE',
  services: 'FREE',
  memberships: 'FREE',
  classes: 'FREE',
  reservations: 'STARTER',
  coupons: 'STARTER',
  expenses: 'STARTER',
  'qr-ordering': 'STARTER',
  scheduling: 'STARTER',
  inventory: 'GROWTH',
  kds: 'GROWTH',
  loyalty: 'GROWTH',
  delivery: 'GROWTH',
  'full-analytics': 'GROWTH',
  'daily-summary': 'STARTER',
  'daily-summary-email': 'FREE',
  campaigns: 'PRO',
  'ai-assistant': 'PRO',
  api: 'ENTERPRISE',
  'white-label': 'ENTERPRISE',
};

describe('tier ordering', () => {
  it('is FREE < STARTER < GROWTH < PRO < ENTERPRISE', () => {
    expect([...FEATURE_TIERS]).toEqual(['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE']);
    const ranks = FEATURE_TIERS.map((t) => TIER_ORDER[t]);
    expect(ranks).toEqual([0, 1, 2, 3, 4]);
  });

  it('ranks unknown or missing tiers as FREE (fail closed)', () => {
    expect(tierRank(undefined)).toBe(0);
    expect(tierRank(null)).toBe(0);
    expect(tierRank('PLATINUM')).toBe(0);
    expect(tierRank('growth')).toBe(2);
  });

  it('tierAtLeast compares by rank', () => {
    expect(tierAtLeast('GROWTH', 'STARTER')).toBe(true);
    expect(tierAtLeast('GROWTH', 'GROWTH')).toBe(true);
    expect(tierAtLeast('STARTER', 'GROWTH')).toBe(false);
    expect(tierAtLeast('ENTERPRISE', 'PRO')).toBe(true);
  });

  it('maps plan slugs, their versions and retired rows to tiers', () => {
    expect(planSlugToTier('free')).toBe('FREE');
    expect(planSlugToTier('starter')).toBe('STARTER');
    expect(planSlugToTier('growth')).toBe('GROWTH');
    expect(planSlugToTier('pro')).toBe('PRO');
    expect(planSlugToTier('enterprise')).toBe('ENTERPRISE');
    // D22 versions and the plans v2 retired rows keep their family's tier.
    expect(planSlugToTier('pro-v3')).toBe('PRO');
    expect(planSlugToTier('pro-v1')).toBe('PRO');
    expect(planSlugToTier('growth-v2')).toBe('GROWTH');
    expect(planSlugToTier('mystery')).toBe('FREE');
    expect(planSlugToTier(null)).toBe('FREE');
  });
});

describe('every registry feature has its approved minimum tier', () => {
  it('the table covers the whole registry', () => {
    expect(Object.keys(EXPECTED_TIER).sort()).toEqual(FEATURE_REGISTRY.map((f) => f.slug).sort());
  });

  it.each(FEATURE_REGISTRY.map((f) => [f.slug, f.minimumTier] as const))(
    '%s needs %s',
    (slug, tier) => {
      expect(tier).toBe(EXPECTED_TIER[slug]);
    },
  );

  it.each(FEATURE_REGISTRY.map((f) => f.slug))(
    '%s is granted exactly from its tier upwards (no picks)',
    (slug) => {
      const min = EXPECTED_TIER[slug];
      for (const tier of FEATURE_TIERS) {
        expect(featureGranted(tier, slug)).toBe(TIER_ORDER[tier] >= TIER_ORDER[min]);
      }
    },
  );

  it('an unknown slug is never granted', () => {
    expect(featureGranted('ENTERPRISE', 'teleportation')).toBe(false);
  });
});

describe('the Free plan: 2 module picks', () => {
  it('the picks are coupons, reservations and expenses, and there are 2', () => {
    expect([...FREE_PICK_SLUGS].sort()).toEqual(['coupons', 'expenses', 'reservations']);
    expect(FREE_PICK_LIMIT).toBe(2);
  });

  it('every business type allows exactly FREE_PICK_LIMIT picks', () => {
    for (const config of Object.values(BUSINESS_TYPE_CONFIGS)) {
      expect(config.freeExtraSlots).toBe(FREE_PICK_LIMIT);
    }
  });

  it('grants the first two enabled picks, in enabledFeatures order', () => {
    const on = ['pos', 'tables', 'expenses', 'menu', 'coupons', 'reservations'];
    expect(grantedFreePicks(on)).toEqual(['expenses', 'coupons']);
    expect(featureGranted('FREE', 'expenses', on)).toBe(true);
    expect(featureGranted('FREE', 'coupons', on)).toBe(true);
    // The third pick is on but not granted (a downgrade left it on).
    expect(featureGranted('FREE', 'reservations', on)).toBe(false);
  });

  it('a pick that is not switched on is not granted on FREE', () => {
    expect(featureGranted('FREE', 'coupons', ['pos'])).toBe(false);
  });

  it('picks never unlock a non-pick feature on FREE', () => {
    const on = ['inventory', 'qr-ordering', 'kds'];
    for (const slug of on) expect(featureGranted('FREE', slug, on)).toBe(false);
  });

  it('on a paid tier every pick is granted, switched on or not', () => {
    for (const slug of FREE_PICK_SLUGS) expect(featureGranted('STARTER', slug, [])).toBe(true);
  });

  it('getAvailableFeatures offers the picks on FREE but not Starter-only features', () => {
    const offered = getAvailableFeatures('FREE', 'restaurant').map((f) => f.slug);
    expect(offered).toEqual(expect.arrayContaining(['tables', 'menu', 'team', 'coupons', 'reservations', 'expenses']));
    expect(offered).not.toContain('qr-ordering');
    expect(offered).not.toContain('kds');
    expect(offered).not.toContain('inventory');
  });

  it('Growth offers KDS, inventory and loyalty; Pro adds campaigns and the assistant', () => {
    const growth = getAvailableFeatures('GROWTH', 'restaurant').map((f) => f.slug);
    expect(growth).toEqual(expect.arrayContaining(['kds', 'inventory', 'loyalty', 'qr-ordering']));
    expect(growth).not.toContain('campaigns');
    expect(growth).not.toContain('ai-assistant');
    const pro = getAvailableFeatures('PRO', 'restaurant').map((f) => f.slug);
    expect(pro).toEqual(expect.arrayContaining(['campaigns', 'ai-assistant']));
  });
});

describe('can(): a plan grants, a toggle enables', () => {
  const ctx = (tier: FeatureTier, enabledFeatures: string[]) => {
    const planFeatures: Record<string, boolean> = {};
    for (const f of FEATURE_REGISTRY) planFeatures[f.slug] = featureGranted(tier, f.slug, enabledFeatures);
    return {
      role: 'business_owner',
      businessType: 'restaurant',
      businessStatus: 'active',
      enabledFeatures,
      planFeatures,
    };
  };

  it('an enabled feature the plan does not grant is denied as plan', () => {
    const r = can(ctx('STARTER', ['pos', 'inventory']), { features: ['inventory'] });
    expect(r).toEqual({ allowed: false, reason: 'plan', feature: 'inventory' });
  });

  it('the same feature on Growth is allowed', () => {
    expect(can(ctx('GROWTH', ['pos', 'inventory']), { features: ['inventory'] })).toEqual({ allowed: true });
  });

  it('a plan-only feature needs no toggle, only the plan', () => {
    expect(can(ctx('GROWTH', ['pos']), { features: ['full-analytics'] })).toEqual({ allowed: true });
    expect(can(ctx('STARTER', ['pos']), { features: ['full-analytics'] })).toEqual({
      allowed: false,
      reason: 'plan',
      feature: 'full-analytics',
    });
  });

  it('a third Free pick is denied as plan', () => {
    const on = ['pos', 'tables', 'coupons', 'expenses', 'reservations'];
    expect(can(ctx('FREE', on), { features: ['coupons'] })).toEqual({ allowed: true });
    expect(can(ctx('FREE', on), { features: ['reservations'] })).toMatchObject({ reason: 'plan' });
  });

  it('without plan data the toggle is trusted (back-compat)', () => {
    const r = can(
      { role: 'business_owner', businessType: 'restaurant', businessStatus: 'active', enabledFeatures: ['inventory'] },
      { features: ['inventory'] },
    );
    expect(r).toEqual({ allowed: true });
  });

  it('in feature grace a dropped feature stays readable, plan-only never does', () => {
    const graced = { ...ctx('FREE', ['pos', 'inventory']), graceActive: true };
    expect(can(graced, { features: ['inventory'] })).toEqual({ allowed: true });
    expect(can(graced, { features: ['inventory'], write: true })).toMatchObject({
      reason: 'grace_readonly',
    });
    expect(can(graced, { features: ['full-analytics'] })).toMatchObject({ reason: 'plan' });
  });
});
