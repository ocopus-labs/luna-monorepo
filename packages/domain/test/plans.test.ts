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
  // Pricing v4 (pricing-v4/DECISIONS.md #5): one kitchen screen on Starter.
  kds: 'STARTER',
  loyalty: 'GROWTH',
  // Pricing v4 splits: the lite halves on Starter (simple stock is FREE for
  // retail through `minimumTierByType`, pinned in pricing-v4.test.ts).
  'simple-stock': 'STARTER',
  'loyalty-lite': 'STARTER',
  // PD-31: the day close (Z report) on every plan.
  'day-close': 'FREE',
  delivery: 'GROWTH',
  'full-analytics': 'GROWTH',
  'daily-summary': 'STARTER',
  'daily-summary-email': 'FREE',
  // Pricing v3 (pricing-v3/PLANS.md §10, approved 2026-10-23).
  'online-ordering': 'STARTER',
  'online-bookings': 'STARTER',
  reviews: 'STARTER',
  'guest-page-themes': 'STARTER',
  attendance: 'GROWTH',
  'ai-assistant': 'GROWTH',
  campaigns: 'PRO',
  'white-label': 'PRO',
  'lan-hub': 'PRO',
  'accounting-integrations': 'PRO',
  'inventory-automation': 'PRO',
  'priority-support': 'PRO',
  api: 'ENTERPRISE',
  franchise: 'ENTERPRISE',
  // Pricing v4 (DECISIONS #7): company tools for one owner on Growth.
  company: 'GROWTH',
  'custom-domain': 'ENTERPRISE',
  // RX-01 retail-ERP slugs (retail-erp-plan §8 Q8).
  purchasing: 'GROWTH',
  // Pricing v4 (DECISIONS #7): was ENTERPRISE.
  'stock-transfers': 'GROWTH',
  'accounting-ledgers': 'PRO',
  einvoice: 'PRO',
  promotions: 'GROWTH',
  alterations: 'GROWTH',
  // RX-70 (M2b, §9 K4): small shops quote too.
  estimates: 'STARTER',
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

  it('Growth offers KDS, inventory, loyalty and the assistant taster; Pro adds campaigns', () => {
    const growth = getAvailableFeatures('GROWTH', 'restaurant').map((f) => f.slug);
    expect(growth).toEqual(
      expect.arrayContaining(['kds', 'inventory', 'loyalty', 'qr-ordering', 'ai-assistant']),
    );
    expect(growth).not.toContain('campaigns');
    expect(getAvailableFeatures('STARTER', 'restaurant').map((f) => f.slug)).not.toContain(
      'ai-assistant',
    );
    const pro = getAvailableFeatures('PRO', 'restaurant').map((f) => f.slug);
    expect(pro).toEqual(expect.arrayContaining(['campaigns', 'ai-assistant']));
  });
});

describe('pricing v3 registry (P1)', () => {
  const PLAN_ONLY = [
    'full-analytics',
    'daily-summary',
    'daily-summary-email',
    'guest-page-themes',
    'attendance',
    'white-label',
    'lan-hub',
    'accounting-integrations',
    'inventory-automation',
    'priority-support',
    'franchise',
    'custom-domain',
    // Pricing v4.
    'company',
    'day-close',
  ];
  const PLAN_DECIDES = ['online-ordering', 'online-bookings', 'reviews'];
  const FOOD = ['restaurant', 'cafe', 'bar', 'food_truck'];

  it('marks exactly the approved plan-only features', () => {
    expect(FEATURE_REGISTRY.filter((f) => f.planOnly).map((f) => f.slug).sort()).toEqual(
      [...PLAN_ONLY].sort(),
    );
  });

  it('the guest channels are toggles the plan decides, never plan-only', () => {
    expect(FEATURE_REGISTRY.filter((f) => f.planDecides).map((f) => f.slug).sort()).toEqual(
      [...PLAN_DECIDES].sort(),
    );
    for (const f of FEATURE_REGISTRY) expect(!!(f.planOnly && f.planDecides)).toBe(false);
  });

  it('no business type offers a plan-only feature (it is never in enabledFeatures)', () => {
    for (const config of Object.values(BUSINESS_TYPE_CONFIGS)) {
      const listed = [...config.coreFeatures, ...config.availableFeatures, ...config.defaultExtras];
      expect(listed.filter((s) => PLAN_ONLY.includes(s))).toEqual([]);
    }
  });

  it.each(FOOD)('offers online ordering, online bookings and reviews to %s', (type) => {
    expect(BUSINESS_TYPE_CONFIGS[type]!.availableFeatures).toEqual(
      expect.arrayContaining(PLAN_DECIDES),
    );
  });

  it.each(['restaurant', 'cafe', 'food_truck'])(
    'switches online ordering and reviews on by default for %s',
    (type) => {
      expect(BUSINESS_TYPE_CONFIGS[type]!.defaultExtras).toEqual(
        expect.arrayContaining(['online-ordering', 'reviews']),
      );
      expect(BUSINESS_TYPE_CONFIGS[type]!.defaultExtras).not.toContain('online-bookings');
    },
  );

  it('the dependencies point at real slugs', () => {
    const slugs = new Set(FEATURE_REGISTRY.map((f) => f.slug));
    for (const f of FEATURE_REGISTRY) for (const d of f.dependsOn ?? []) expect(slugs.has(d)).toBe(true);
    expect(FEATURE_REGISTRY.find((f) => f.slug === 'online-ordering')?.dependsOn).toEqual(['menu']);
    expect(FEATURE_REGISTRY.find((f) => f.slug === 'online-bookings')?.dependsOn).toEqual([
      'reservations',
    ]);
  });

  it('only custom-domain is unbacked (every RX-01 retail-ERP slug has shipped)', () => {
    expect(FEATURE_REGISTRY.filter((f) => f.backed === false).map((f) => f.slug)).toEqual([
      // Pricing v4: reserved for PV4-7 (the stamp card engine).
      'loyalty-lite',
      'custom-domain',
      // RX-04 shipped `purchasing` (goods receipts), RX-10 `stock-transfers`,
      // RX-30 `accounting-ledgers` (Finance › Books), RX-24 `einvoice`,
      // RX-21 `promotions`, RX-49 `alterations`.
    ]);
  });

  it('a Free business with the default-on guest channels is not granted them', () => {
    const on = ['pos', 'menu', 'online-ordering', 'reviews'];
    expect(featureGranted('FREE', 'online-ordering', on)).toBe(false);
    expect(featureGranted('FREE', 'reviews', on)).toBe(false);
    expect(featureGranted('STARTER', 'online-ordering', on)).toBe(true);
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
