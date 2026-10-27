import type { Entitlement, loadEndingGrants } from 'src/lib/billing';
import { BusinessPlanSummary } from './interfaces';

/**
 * CH-3: the `billing` block of the business context (per-business plan,
 * brief §3.1; pricing v3 grants §2.2 and the P3 ending-grants notice).
 */
export function billingSummary(
  entitlement: Entitlement,
  endingGrants: Awaited<ReturnType<typeof loadEndingGrants>>,
  featureGraceExpiresAt: Date | null,
): BusinessPlanSummary {
  return {
    planSlug: entitlement.plan.slug,
    planName: entitlement.plan.displayName,
    tier: entitlement.tier,
    entitled: entitlement.entitled,
    status: entitlement.status,
    source: entitlement.source,
    currentPeriodEnd: entitlement.periodEnd,
    cancelAtPeriodEnd: entitlement.cancelAtPeriodEnd,
    trialEndsAt: entitlement.trialEndsAt,
    compUntil: entitlement.compUntil,
    pastDueEndsAt: entitlement.pastDueEndsAt,
    pendingPlanName: entitlement.pendingPlan?.displayName ?? null,
    pendingPlanEffectiveAt: entitlement.pendingPlanEffectiveAt,
    grants: entitlement.grants,
    grantedTier: entitlement.grantedTier,
    grantsValidUntil: entitlement.grantsValidUntil,
    endingGrants,
    graceExpiresAt:
      featureGraceExpiresAt && featureGraceExpiresAt > new Date()
        ? featureGraceExpiresAt
        : null,
  };
}
