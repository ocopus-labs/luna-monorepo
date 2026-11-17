import { ForbiddenException } from '@nestjs/common';
import { assertFeatureOpen } from './feature-open.util';

/**
 * Pricing v4 M2: a route open on `simple-stock` whose waste movement needs
 * full `inventory` applies the guard's rule for that slug in the handler.
 */
const refusal = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenException);
    return (e as ForbiddenException).getResponse();
  }
  throw new Error('expected a refusal');
};

describe('assertFeatureOpen', () => {
  it('Starter with simple stock: waste (inventory) is not switched on', () => {
    expect(
      refusal(() =>
        assertFeatureOpen(
          { enabledFeatures: ['simple-stock'], tier: 'STARTER' },
          'inventory',
        ),
      ),
    ).toMatchObject({ code: 'FEATURE_DISABLED', feature: 'inventory' });
  });

  it('inventory switched on below its tier: FEATURE_NOT_IN_PLAN naming Growth', () => {
    expect(
      refusal(() =>
        assertFeatureOpen(
          { enabledFeatures: ['inventory'], tier: 'STARTER', type: 'retail' },
          'inventory',
        ),
      ),
    ).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      details: { feature: 'inventory', requiredTier: 'GROWTH' },
    });
  });

  it('Growth with inventory on, or a tier:GROWTH grant: open', () => {
    expect(() =>
      assertFeatureOpen(
        { enabledFeatures: ['inventory'], tier: 'GROWTH' },
        'inventory',
      ),
    ).not.toThrow();
    expect(() =>
      assertFeatureOpen(
        {
          enabledFeatures: ['inventory'],
          tier: 'FREE',
          grants: ['tier:GROWTH'],
        },
        'inventory',
      ),
    ).not.toThrow();
  });

  it('per-type tiers apply: simple stock on Free for retail only', () => {
    expect(() =>
      assertFeatureOpen(
        { enabledFeatures: ['simple-stock'], tier: 'FREE', type: 'retail' },
        'simple-stock',
      ),
    ).not.toThrow();
    expect(
      refusal(() =>
        assertFeatureOpen(
          { enabledFeatures: ['simple-stock'], tier: 'FREE', type: 'cafe' },
          'simple-stock',
        ),
      ),
    ).toMatchObject({ code: 'FEATURE_NOT_IN_PLAN', requiredTier: 'STARTER' });
  });

  it('no state at all fails closed', () => {
    expect(
      refusal(() => assertFeatureOpen(undefined, 'inventory')),
    ).toMatchObject({ code: 'FEATURE_DISABLED' });
  });
});
