import { describe, expect, it } from 'vitest';
import { BUSINESS_TYPES } from '../src/business-types';
import { BUSINESS_TYPE_CONFIGS, getFeatureTypeConfig } from '../src/feature-registry';
import { NAV_ITEMS, businessRoute } from '../src/nav';

describe('analytics is core (analytics-brief Q35, BE-ANA-17)', () => {
  it('is a core feature of every business type, never an extra', () => {
    for (const type of Object.values(BUSINESS_TYPES) as string[]) {
      const config = getFeatureTypeConfig(type);
      expect(config.coreFeatures, type).toContain('analytics');
      expect(config.availableFeatures, type).not.toContain('analytics');
    }
    for (const [type, config] of Object.entries(BUSINESS_TYPE_CONFIGS)) {
      expect(config.coreFeatures, type).toContain('analytics');
    }
  });

  it('an unknown type falls back to a config with analytics core', () => {
    expect(getFeatureTypeConfig('not-a-type').coreFeatures).toContain('analytics');
  });
});

describe('the Home nav entry (BE-ANA-07)', () => {
  it('depends on the member-readable home route, not a money route', () => {
    const home = NAV_ITEMS.find((i) => i.id === 'dashboard');
    expect(home?.route).toEqual(businessRoute('home'));
    expect(home?.feature).toBeUndefined();
  });
});
