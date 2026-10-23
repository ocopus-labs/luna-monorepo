import { Prisma } from '@prisma/client';
import type { SubscriptionPlan } from '@prisma/client';
import {
  YEARLY_BILLING_ENABLED,
  featureGranted,
  planSlugToTier,
} from '@ocopus/domain';
import type {
  PlanFeaturesDto,
  SubscriptionPlanDto,
  SubscriptionPlansTrialDto,
} from './dto/subscription-response.dto';
import {
  billingConfig,
  rzpBillingUsable,
} from 'src/lib/billing/billing-config';

/** Razorpay can take a checkout here: the fake, or usable keys. */
function razorpaySelling(): boolean {
  return billingConfig().gateway === 'fake' || rzpBillingUsable();
}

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
  const tier = planSlugToTier(slug);
  // Plan-level grants only: Free's two module picks (expenses is one) are a
  // choice, not a grant, so Free says `expenses: false` here.
  const has = (feature: string) => featureGranted(tier, feature);
  return {
    kitchenDisplay: has('kds'),
    // The home dashboard is core (BE-ANA-17); full analytics is GROWTH.
    analytics: has('full-analytics') ? 'advanced' : 'basic',
    inventory: has('inventory'),
    expenses: has('expenses'),
    api: has('api'),
    whiteLabel: has('white-label'),
    onlineOrdering: has('online-ordering'),
    reviews: has('reviews'),
    lanHub: has('lan-hub'),
    accountingIntegrations: has('accounting-integrations'),
    prioritySupport: has('priority-support'),
    franchise: has('franchise'),
  };
}

export function toPlanDto(plan: SubscriptionPlan): SubscriptionPlanDto {
  const tier = planSlugToTier(plan.slug);
  const monthly = Number(plan.priceMonthly);
  return {
    id: plan.id,
    name: plan.name,
    slug: plan.slug,
    tier,
    displayName: plan.displayName,
    description: plan.description ?? null,
    priceMonthly: money(plan.priceMonthly),
    // Yearly isn't sold yet (D10, BE-PA-37): the public list never shows a
    // yearly price an owner can't buy.
    priceYearly:
      YEARLY_BILLING_ENABLED && plan.priceYearly != null
        ? money(plan.priceYearly)
        : null,
    // Display only: the page may say "₹249/mo billed yearly" while the only
    // checkout is monthly (D10). Zero (Free) has no yearly price.
    listPriceYearly:
      plan.priceYearly != null && Number(plan.priceYearly) > 0
        ? money(plan.priceYearly)
        : null,
    contactSales: tier !== 'FREE' && !(monthly > 0),
    currency: plan.currency,
    // On sale on the gateway that takes new checkouts (BE-RZP-04): a
    // Razorpay plan id while Razorpay (or the fake) is on, else Dodo.
    purchasable:
      !!(billingConfig().razorpayCheckout
        ? plan.rzpPlanIdMonthly && razorpaySelling()
        : plan.dodoProductId) &&
      plan.status === 'active' &&
      plan.isPublic &&
      monthly > 0,
    maxTeamMembers: limitOrNull(plan.maxTeamMembers),
    maxDevices: limitOrNull(plan.maxDevices),
    campaignEmailsPerPeriod: limitOrNull(plan.campaignEmailsPerPeriod),
    maxOrdersPerMonth: limitOrNull(plan.maxOrdersPerMonth),
    aiMessagesPerPeriod: limitOrNull(plan.aiMessagesPerPeriod),
    aiTrialMessages: limitOrNull(plan.aiTrialMessages),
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
