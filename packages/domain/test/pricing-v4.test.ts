import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  FEATURE_TIERS,
  KDS_SCREEN_LIMITS,
  TIER_ORDER,
  can,
  featureGranted,
  featureGrantedFor,
  featureSwitchedOn,
  getAvailableFeatures,
  getFeatureBySlug,
  kdsScreenLimit,
  minimumTierFor,
  planFeaturesForTier,
  type FeatureTier,
} from '../src';

/**
 * Pricing v4 Option B (`tmp-inv/pricing-v4/DECISIONS.md`), PV4-1: the
 * registry moves, the lite splits, the per-type override and the guarantee
 * that no feature moved **up** a tier (so no paying or comped business loses
 * anything through this change alone; PV4-3's grandfather is for later moves).
 */

/** Every slug's tier in pricing v3, before PV4-1. */
const V3_TIER: Record<string, FeatureTier> = {
  pos: 'FREE',
  orders: 'FREE',
  customers: 'FREE',
  tables: 'FREE',
  menu: 'FREE',
  appointments: 'FREE',
  services: 'FREE',
  memberships: 'FREE',
  classes: 'FREE',
  reservations: 'STARTER',
  'qr-ordering': 'STARTER',
  'online-ordering': 'STARTER',
  'online-bookings': 'STARTER',
  reviews: 'STARTER',
  'guest-page-themes': 'STARTER',
  inventory: 'GROWTH',
  expenses: 'STARTER',
  loyalty: 'GROWTH',
  coupons: 'STARTER',
  campaigns: 'PRO',
  team: 'FREE',
  analytics: 'FREE',
  'full-analytics': 'GROWTH',
  'daily-summary': 'STARTER',
  'daily-summary-email': 'FREE',
  delivery: 'GROWTH',
  scheduling: 'STARTER',
  attendance: 'GROWTH',
  kds: 'GROWTH',
  'ai-assistant': 'GROWTH',
  'white-label': 'PRO',
  'lan-hub': 'PRO',
  'accounting-integrations': 'PRO',
  'inventory-automation': 'PRO',
  'priority-support': 'PRO',
  api: 'ENTERPRISE',
  franchise: 'ENTERPRISE',
  'custom-domain': 'ENTERPRISE',
  purchasing: 'GROWTH',
  'stock-transfers': 'ENTERPRISE',
  'accounting-ledgers': 'PRO',
  einvoice: 'PRO',
  promotions: 'GROWTH',
  alterations: 'GROWTH',
  estimates: 'STARTER',
};

const TYPES = Object.keys(BUSINESS_TYPE_CONFIGS);

describe('pricing v4: nothing moves up a tier', () => {
  it.each(Object.keys(V3_TIER))('%s needs no higher tier than in v3, for any type', (slug) => {
    for (const type of [undefined, ...TYPES]) {
      expect(
        TIER_ORDER[minimumTierFor(slug, type)],
        `${slug} for ${type ?? 'no type'}`,
      ).toBeLessThanOrEqual(TIER_ORDER[V3_TIER[slug]!]);
    }
  });

  it('every v3 grant still grants at every tier it did (a tier:PRO comp keeps everything)', () => {
    for (const [slug, tier] of Object.entries(V3_TIER)) {
      for (const t of FEATURE_TIERS) {
        if (TIER_ORDER[t] >= TIER_ORDER[tier]) expect(featureGranted(t, slug), `${slug}@${t}`).toBe(true);
      }
      if (TIER_ORDER[tier] <= TIER_ORDER.PRO) {
        expect(featureGranted('FREE', slug, undefined, ['tier:PRO']), slug).toBe(true);
      }
    }
  });

  it('the moves down are exactly the approved ones', () => {
    const moved = Object.entries(V3_TIER)
      .filter(([slug, tier]) => getFeatureBySlug(slug)!.minimumTier !== tier)
      .map(([slug]) => `${slug}:${V3_TIER[slug]}->${getFeatureBySlug(slug)!.minimumTier}`)
      .sort();
    expect(moved).toEqual(['kds:GROWTH->STARTER', 'stock-transfers:ENTERPRISE->GROWTH']);
  });

  it('the new slugs and their tiers', () => {
    const added = FEATURE_REGISTRY.filter((f) => !(f.slug in V3_TIER))
      .map((f) => `${f.slug}:${f.minimumTier}`)
      .sort();
    expect(added).toEqual([
      'company:GROWTH',
      'day-close:FREE',
      'loyalty-lite:STARTER',
      'simple-stock:STARTER',
    ]);
  });
});

describe('minimumTierByType', () => {
  it('simple stock is FREE for retail and STARTER for everyone else', () => {
    expect(minimumTierFor('simple-stock', 'retail')).toBe('FREE');
    for (const type of TYPES.filter((t) => t !== 'retail')) {
      expect(minimumTierFor('simple-stock', type), type).toBe('STARTER');
    }
    // A caller that doesn't know the type fails closed.
    expect(minimumTierFor('simple-stock')).toBe('STARTER');
    expect(minimumTierFor('no-such-feature')).toBe('ENTERPRISE');
  });

  it('an override can only lower a tier, never raise it', () => {
    const def = { minimumTier: 'STARTER' as const, minimumTierByType: { retail: 'PRO' as const } };
    expect(minimumTierFor(def, 'retail')).toBe('STARTER');
  });

  it('featureGrantedFor, planFeaturesForTier and getAvailableFeatures read the type', () => {
    expect(featureGrantedFor('FREE', 'simple-stock', { businessType: 'retail' })).toBe(true);
    expect(featureGrantedFor('FREE', 'simple-stock', { businessType: 'cafe' })).toBe(false);
    expect(featureGranted('FREE', 'simple-stock')).toBe(false);
    expect(planFeaturesForTier('FREE', [], [], 'retail')['simple-stock']).toBe(true);
    expect(planFeaturesForTier('FREE', [], [], 'restaurant')['simple-stock']).toBe(false);
    expect(getAvailableFeatures('FREE', 'retail').map((f) => f.slug)).toContain('simple-stock');
    expect(getAvailableFeatures('FREE', 'cafe').map((f) => f.slug)).not.toContain('simple-stock');
    expect(getAvailableFeatures('STARTER', 'cafe').map((f) => f.slug)).toContain('simple-stock');
  });

  it('can() lets a retail Free business with stock on reach the stock screens', () => {
    const ctx = {
      role: 'business_owner',
      businessType: 'retail',
      businessStatus: 'active',
      enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'menu', 'inventory'],
      planFeatures: planFeaturesForTier('FREE', ['inventory'], [], 'retail'),
    };
    expect(can(ctx, { features: ['simple-stock'] })).toEqual({ allowed: true });
    // Full inventory (recipes, counts) stays on Growth.
    expect(can(ctx, { features: ['inventory'] })).toMatchObject({ allowed: false, reason: 'plan' });
  });
});

describe('lite splits', () => {
  it('every type that offers inventory offers simple stock, and loyalty offers loyalty-lite', () => {
    for (const [type, c] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      if (c.availableFeatures.includes('inventory')) expect(c.availableFeatures, type).toContain('simple-stock');
      if (c.availableFeatures.includes('loyalty')) expect(c.availableFeatures, type).toContain('loyalty-lite');
    }
  });

  it('the full features cover the lite ones (an existing toggle keeps working)', () => {
    expect(featureSwitchedOn('simple-stock', ['inventory'])).toBe(true);
    expect(featureSwitchedOn('loyalty-lite', ['loyalty'])).toBe(true);
    expect(featureSwitchedOn('inventory', ['simple-stock'])).toBe(false);
    expect(featureSwitchedOn('loyalty', ['loyalty-lite'])).toBe(false);
  });

  it('a grant of the full feature grants its lite half (existing inventory / loyalty grants keep working)', () => {
    expect(featureGranted('FREE', 'simple-stock', [], ['inventory'])).toBe(true);
    expect(featureGranted('FREE', 'loyalty-lite', [], ['loyalty'])).toBe(true);
    // Never the other way round.
    expect(featureGranted('FREE', 'inventory', [], ['simple-stock'])).toBe(false);
  });

  it('loyalty-lite is reserved (unbacked) until PV4-7 builds the stamp card', () => {
    expect(getFeatureBySlug('loyalty-lite')?.backed).toBe(false);
    expect(getAvailableFeatures('ENTERPRISE', 'cafe').map((f) => f.slug)).not.toContain('loyalty-lite');
  });

  it('kitchen screens: none on Free, one on Starter, unlimited from Growth; a tier grant lends its limit', () => {
    expect(KDS_SCREEN_LIMITS).toEqual({ FREE: 0, STARTER: 1, GROWTH: -1, PRO: -1, ENTERPRISE: -1 });
    expect(kdsScreenLimit('STARTER')).toBe(1);
    expect(kdsScreenLimit('STARTER', ['tier:PRO'])).toBe(-1);
    expect(kdsScreenLimit('nonsense')).toBe(0);
    // A kds feature grant on Free gets Starter's one screen, not none.
    expect(kdsScreenLimit('FREE', ['kds'])).toBe(1);
    expect(kdsScreenLimit('GROWTH', ['kds'])).toBe(-1);
  });
});

describe('company vs franchise (DECISIONS #7)', () => {
  it('company tools are plan-only GROWTH; the franchise network stays ENTERPRISE', () => {
    expect(getFeatureBySlug('company')).toMatchObject({ minimumTier: 'GROWTH', planOnly: true });
    expect(getFeatureBySlug('franchise')).toMatchObject({ minimumTier: 'ENTERPRISE', planOnly: true });
    expect(featureGranted('GROWTH', 'company')).toBe(true);
    expect(featureGranted('PRO', 'franchise')).toBe(false);
    expect(featureGranted('FREE', 'company', undefined, ['tier:PRO'])).toBe(true);
  });
});

describe('PD-31: the day close (Z report) on every plan', () => {
  it('is granted on FREE for every type, with no toggle', () => {
    expect(getFeatureBySlug('day-close')).toMatchObject({ minimumTier: 'FREE', planOnly: true });
    for (const type of TYPES) {
      expect(planFeaturesForTier('FREE', [], [], type)['day-close'], type).toBe(true);
    }
  });
});
