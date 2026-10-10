import { Prisma } from '@prisma/client';
import type { SubscriptionPlan } from '@prisma/client';
import {
  TIER_ORDER,
  YEARLY_BILLING_ENABLED,
  planSlugToTier,
} from '@ocopus/domain';
import type {
  PlanFeaturesDto,
  SubscriptionPlanDto,
  SubscriptionPlansTrialDto,
} from './dto/subscription-response.dto';

/**
 * Plan rows store "unlimited" as `-1`. On the wire it is `null`; `0` stays
 * `0` (not included). Any other negative value is treated as unlimited too.
 */
export function limitOrNull(limit: number | null | undefined): number | null {
  if (limit === null || limit === undefined || limit < 0) return null;
  return limit;
}

/** Decimal (or its JSON string, after the plans cache) -> `"2499.00"`. */
function money(value: Prisma.Decimal | string | number): string {
  return new Prisma.Decimal(value).toFixed(2);
}

/**
 * Plan feature flags for the plan cards, generated from the registry tiers
 * (D7) so they can't disagree with what the guard enforces again (the seed
 * said Free had no inventory; the registry makes it a Free-tier feature).
 */
export function featuresForPlan(slug: string): PlanFeaturesDto {
  const tier = TIER_ORDER[planSlugToTier(slug)];
  return {
    kitchenDisplay: tier >= TIER_ORDER.PRO,
    // Analytics is core for every business (BE-ANA-17); no level is gated.
    analytics: 'advanced',
    inventory: true,
    expenses: true,
    api: tier >= TIER_ORDER.ENTERPRISE,
    whiteLabel: tier >= TIER_ORDER.ENTERPRISE,
  };
}

export function toPlanDto(plan: SubscriptionPlan): SubscriptionPlanDto {
  return {
    id: plan.id,
    name: plan.name,
    slug: plan.slug,
    displayName: plan.displayName,
    description: plan.description ?? null,
    priceMonthly: money(plan.priceMonthly),
    // Yearly isn't sold yet (D10, BE-PA-37): the public list never shows a
    // yearly price an owner can't buy.
    priceYearly:
      YEARLY_BILLING_ENABLED && plan.priceYearly != null
        ? money(plan.priceYearly)
        : null,
    currency: plan.currency,
    purchasable:
      !!plan.dodoProductId && plan.status === 'active' && plan.isPublic,
    maxLocations: limitOrNull(plan.maxLocations),
    maxTeamMembers: limitOrNull(plan.maxTeamMembers),
    maxOrdersPerMonth: limitOrNull(plan.maxOrdersPerMonth),
    features: featuresForPlan(plan.slug),
    sortOrder: plan.sortOrder,
  };
}

/**
 * The trial line of `GET /subscription/plans` (MKT-BE-2). There is no trial
 * on/off env. `null` means the `BILLING_TRIAL_PLAN_SLUG` plan isn't listed
 * (not public or not active), since a client can't render a trial of a plan
 * it can't see. Note the grant path looks the plan up by slug alone, so a
 * private trial plan still gives owners a trial while this says `null`;
 * keep the trial plan public.
 */
export function toPlansTrialDto(
  cfg: { trialDays: number; trialPlanSlug: string },
  publicPlans: readonly { slug: string }[],
): SubscriptionPlansTrialDto | null {
  if (!publicPlans.some((p) => p.slug === cfg.trialPlanSlug)) return null;
  return { days: cfg.trialDays, planSlug: cfg.trialPlanSlug };
}
