import { ForbiddenException } from '@nestjs/common';
import {
  featureGrantedFor,
  featureSwitchedOn,
  minimumTierFor,
  type FeatureTier,
} from '@ocopus/domain';

/** What a handler reads off `req.businessUser.business` (BusinessAccessState). */
export interface FeatureOpenState {
  enabledFeatures?: readonly string[] | null;
  tier?: FeatureTier | null;
  grants?: readonly string[] | null;
  type?: string | null;
}

/**
 * Pricing v4: a route open on one feature (`simple-stock`) with a part that
 * needs another (`inventory`: logging waste). Applies FeatureAccessGuard's
 * rule for that slug inside the handler: switched on (or covered), and
 * granted by the plan for the business's type. Throws the guard's codes
 * (`FEATURE_DISABLED`, `FEATURE_NOT_IN_PLAN` with `requiredTier`).
 */
export function assertFeatureOpen(
  state: FeatureOpenState | null | undefined,
  slug: string,
): void {
  const enabled = [...(state?.enabledFeatures ?? [])];
  if (!featureSwitchedOn(slug, enabled)) throw featureDisabled(slug);
  if (!grantedFor(state, slug, enabled)) {
    throw featureNotInPlan(slug, minimumTierFor(slug, state?.type));
  }
}

function grantedFor(
  state: FeatureOpenState | null | undefined,
  slug: string,
  enabled: string[],
): boolean {
  return featureGrantedFor(state?.tier ?? 'FREE', slug, {
    enabledFeatures: enabled,
    grants: [...(state?.grants ?? [])],
    businessType: state?.type,
  });
}

function featureDisabled(slug: string): ForbiddenException {
  return new ForbiddenException({
    code: 'FEATURE_DISABLED',
    feature: slug,
    message: `Feature "${slug}" is not enabled for this business. Enable it in Settings > Features.`,
  });
}

function featureNotInPlan(
  slug: string,
  requiredTier: FeatureTier,
): ForbiddenException {
  return new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    feature: slug,
    requiredTier,
    details: { feature: slug, requiredTier },
    message: `"${slug}" isn't on this business's plan. The owner can upgrade to turn it on.`,
  });
}
