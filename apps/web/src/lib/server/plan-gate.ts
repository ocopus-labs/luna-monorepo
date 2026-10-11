import type { BusinessContext } from '@ocopus/client-core';
import { featureGranted, type CapabilityReason, type CapabilityResult } from '@ocopus/domain';

/**
 * Why a page is closed, with the plan named when that is the real reason.
 * `can()` reports a switched-off feature as `feature_disabled` before it
 * looks at the plan, so a Free business on the inventory page would be told
 * to "turn it on" when its plan can't (the toggle would only 403
 * PLAN_FEATURE_REQUIRED). When the business's tier wouldn't grant the
 * feature even switched on, the reason is `plan`. A Free pick (coupons,
 * reservations, expenses) is grantable on Free, so it stays "turned off".
 */
export function denialReason(
  context: Pick<BusinessContext, 'tier'>,
  result: CapabilityResult,
): CapabilityReason | null {
  if (result.allowed) return null;
  const feature = result.feature;
  if (
    result.reason === 'feature_disabled' &&
    feature &&
    !featureGranted(context.tier, feature, [feature])
  ) {
    return 'plan';
  }
  return result.reason;
}
