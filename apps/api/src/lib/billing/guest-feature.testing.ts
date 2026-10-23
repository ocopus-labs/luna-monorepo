import { FEATURE_REGISTRY } from '@ocopus/domain';
import type { BusinessAccessState } from 'src/lib/common/utils/access-cache.util';

/**
 * Test fixtures for the guest plan gates (pricing v3 P4). Specs of services
 * that call `loadGuestFeatureState` mock it with one of these, so a fixture
 * prisma without the subscription tables still answers:
 *
 *   jest.mock('src/lib/billing/guest-feature', () => ({
 *     ...jest.requireActual('src/lib/billing/guest-feature'),
 *     loadGuestFeatureState: jest.fn(async () =>
 *       jest.requireActual('src/lib/billing/guest-feature.testing').grantedGuestAccess(),
 *     ),
 *   }));
 *
 * Not imported by any runtime code.
 */

/** Every feature granted and switched on (an Enterprise business). */
export function grantedGuestAccess(
  overrides: Partial<BusinessAccessState> = {},
): BusinessAccessState {
  return {
    status: 'active',
    tier: 'ENTERPRISE',
    grants: [],
    featureGraceExpiresAt: null,
    enabledFeatures: FEATURE_REGISTRY.filter((f) => !f.planOnly).map(
      (f) => f.slug,
    ),
    ...overrides,
  };
}

/** A Free business with the given toggles on (food-type defaults). */
export function freeGuestAccess(
  overrides: Partial<BusinessAccessState> = {},
): BusinessAccessState {
  return {
    status: 'active',
    tier: 'FREE',
    grants: [],
    featureGraceExpiresAt: null,
    enabledFeatures: [
      'pos',
      'orders',
      'menu',
      'tables',
      'online-ordering',
      'reviews',
    ],
    ...overrides,
  };
}
