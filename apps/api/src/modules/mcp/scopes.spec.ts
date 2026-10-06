import {
  FEATURE_SCOPES,
  SCOPE_FEATURES,
  VALID_SCOPES,
  filterScopesByFeatures,
} from './scopes';
import { accessFingerprint } from './session-registry';
import { FEATURE_REGISTRY } from 'src/modules/business/config/feature-registry';

/** AI-04: tool scopes follow the business's enabled features. */
describe('filterScopesByFeatures', () => {
  it('drops loyalty tools when loyalty is off', () => {
    const scopes = filterScopesByFeatures(FEATURE_SCOPES, ['pos', 'orders']);
    expect(scopes).not.toContain('loyalty');
    expect(scopes).not.toContain('kitchen');
    expect(scopes).toContain('orders');
    expect(scopes).toContain('customers');
  });

  it('keeps them when the feature is on', () => {
    expect(filterScopesByFeatures(['loyalty'], ['loyalty'])).toEqual([
      'loyalty',
    ]);
  });

  it('never filters the destructive meta-scope', () => {
    expect(filterScopesByFeatures(['destructive'], [])).toEqual([
      'destructive',
    ]);
  });

  it('maps only real scopes to real feature slugs', () => {
    const slugs = new Set(FEATURE_REGISTRY.map((f) => f.slug));
    for (const [scope, feature] of Object.entries(SCOPE_FEATURES)) {
      expect(VALID_SCOPES as readonly string[]).toContain(scope);
      expect(slugs.has(feature)).toBe(true);
    }
  });
});

describe('accessFingerprint', () => {
  it('is order-insensitive and changes when grants change', () => {
    const a = accessFingerprint({ scopes: ['a', 'b'], permissions: ['x'] });
    expect(accessFingerprint({ scopes: ['b', 'a'], permissions: ['x'] })).toBe(
      a,
    );
    expect(accessFingerprint({ scopes: ['a'], permissions: ['x'] })).not.toBe(
      a,
    );
    expect(accessFingerprint({ scopes: ['a', 'b'], permissions: [] })).not.toBe(
      a,
    );
  });
});
