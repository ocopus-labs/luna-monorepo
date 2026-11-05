import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TYPE_CONFIGS,
  FOOD_BACK_OFFICE,
  KITCHEN_BUSINESS_TYPES,
  claimsInputTaxCredit,
  can,
  getAvailableFeatures,
  getDefaultFeatures,
  getFeatureBySlug,
  getFeatureTypeConfig,
  type CapabilityContext,
} from '../src/index';

/**
 * User decision 2026-11-05: the ERP back office retail has (books, purchase
 * bills and payables, transfers, e-invoice / EWB files, promotions,
 * estimates) is offered to every food type too. Alterations stay retail.
 */
const FOOD = [...KITCHEN_BUSINESS_TYPES];

describe('food types get the back office', () => {
  it('is the retail ERP set less alterations', () => {
    const retail = BUSINESS_TYPE_CONFIGS.retail!.availableFeatures;
    expect([...FOOD_BACK_OFFICE].sort()).toEqual(
      [
        'purchasing',
        'stock-transfers',
        'accounting-ledgers',
        'einvoice',
        'promotions',
        'estimates',
      ].sort(),
    );
    for (const slug of FOOD_BACK_OFFICE) expect(retail).toContain(slug);
  });

  it('every food type offers it, none as a default, and never alterations', () => {
    expect(FOOD).toEqual(['restaurant', 'cafe', 'bar', 'food_truck']);
    for (const t of FOOD) {
      const c = BUSINESS_TYPE_CONFIGS[t]!;
      for (const slug of FOOD_BACK_OFFICE) {
        expect(c.availableFeatures, `${t} ${slug}`).toContain(slug);
        expect(c.defaultExtras, `${t} ${slug}`).not.toContain(slug);
        expect(getDefaultFeatures(t), `${t} ${slug}`).not.toContain(slug);
      }
      expect(c.availableFeatures, t).not.toContain('alterations');
    }
  });

  it('tiers are unchanged: Pro offers books and e-invoice, Growth purchasing and promotions, Enterprise transfers', () => {
    expect(getFeatureBySlug('accounting-ledgers')?.minimumTier).toBe('PRO');
    expect(getFeatureBySlug('einvoice')?.minimumTier).toBe('PRO');
    expect(getFeatureBySlug('purchasing')?.minimumTier).toBe('GROWTH');
    expect(getFeatureBySlug('promotions')?.minimumTier).toBe('GROWTH');
    expect(getFeatureBySlug('stock-transfers')?.minimumTier).toBe('ENTERPRISE');
    expect(getFeatureBySlug('estimates')?.minimumTier).toBe('STARTER');
    const slugs = (tier: string) =>
      getAvailableFeatures(tier, 'restaurant').map((f) => f.slug);
    expect(slugs('GROWTH')).toEqual(
      expect.arrayContaining(['purchasing', 'promotions', 'estimates']),
    );
    expect(slugs('GROWTH')).not.toContain('accounting-ledgers');
    expect(slugs('PRO')).toEqual(
      expect.arrayContaining(['accounting-ledgers', 'einvoice']),
    );
    expect(slugs('PRO')).not.toContain('stock-transfers');
    expect(slugs('ENTERPRISE')).toContain('stock-transfers');
  });

  it('a restaurant central kitchen (warehouse) keeps transfers, purchasing and books, sells nothing', () => {
    const wh = getFeatureTypeConfig('restaurant', 'warehouse');
    expect(wh.availableFeatures).toEqual(
      expect.arrayContaining([
        'purchasing',
        'stock-transfers',
        'accounting-ledgers',
        'einvoice',
      ]),
    );
    for (const s of ['promotions', 'estimates', 'tables', 'qr-ordering'])
      expect(wh.availableFeatures).not.toContain(s);
  });

  it('can() opens Books for a restaurant on Pro with it on, and says why when not', () => {
    const ctx: CapabilityContext = {
      role: 'restaurant_owner',
      businessType: 'restaurant',
      businessStatus: 'active',
      enabledFeatures: ['pos', 'orders', 'accounting-ledgers'],
      planFeatures: { 'accounting-ledgers': true },
    };
    expect(can(ctx, { features: ['accounting-ledgers'] })).toEqual({
      allowed: true,
    });
    expect(
      can({ ...ctx, enabledFeatures: ['pos'] }, { features: ['accounting-ledgers'] }),
    ).toMatchObject({ allowed: false, reason: 'feature_disabled' });
    expect(
      can({ ...ctx, planFeatures: { 'accounting-ledgers': false } }, { features: ['accounting-ledgers'] }),
    ).toMatchObject({ allowed: false, reason: 'plan' });
    expect(
      can({ ...ctx, enabledFeatures: ['alterations'] }, { features: ['alterations'] }),
    ).toMatchObject({ allowed: false, reason: 'feature_unavailable_for_type' });
  });
});

describe('claimsInputTaxCredit', () => {
  const gst = (gstConfig: Record<string, unknown> = {}) => ({
    enabled: true,
    regime: 'gst_india',
    gstConfig,
  });

  it('food types claim none by default (restaurant service at 5 % without ITC)', () => {
    for (const t of FOOD) expect(claimsInputTaxCredit(gst(), t), t).toBe(false);
    expect(claimsInputTaxCredit(undefined, 'restaurant')).toBe(false);
  });

  it('other types claim by default', () => {
    for (const t of ['retail', 'salon', 'clinic', 'other'])
      expect(claimsInputTaxCredit(gst(), t), t).toBe(true);
    expect(claimsInputTaxCredit(gst(), null)).toBe(true);
  });

  it('the owner’s choice wins (a restaurant in specified premises at 18 % with ITC)', () => {
    expect(claimsInputTaxCredit(gst({ claimInputTax: true }), 'restaurant')).toBe(true);
    expect(claimsInputTaxCredit(gst({ claimInputTax: false }), 'retail')).toBe(false);
  });

  it('never on the composition scheme (s.10(4)), whatever was chosen', () => {
    expect(
      claimsInputTaxCredit(gst({ compositionScheme: true, claimInputTax: true }), 'retail'),
    ).toBe(false);
    expect(
      claimsInputTaxCredit(gst({ compositionScheme: true, claimInputTax: true }), 'restaurant'),
    ).toBe(false);
  });
});
