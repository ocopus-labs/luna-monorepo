import { Prisma } from '@prisma/client';
import type { Subscription, SubscriptionPlan } from '@prisma/client';
import type {
  PlanFeaturesDto,
  SubscriptionDto,
  SubscriptionPlanDto,
  UsageStatsDto,
} from './dto/subscription-response.dto';
import type { UsageStats } from './interfaces';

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

const FEATURE_DEFAULTS: PlanFeaturesDto = {
  kitchenDisplay: false,
  analytics: 'basic',
  inventory: false,
  expenses: false,
  api: false,
  whiteLabel: false,
};

function toFeatures(raw: unknown): PlanFeaturesDto {
  const f =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    kitchenDisplay: f.kitchenDisplay === true,
    analytics:
      f.analytics === 'advanced' ? 'advanced' : FEATURE_DEFAULTS.analytics,
    inventory: f.inventory === true,
    expenses: f.expenses === true,
    api: f.api === true,
    whiteLabel: f.whiteLabel === true,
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
    priceYearly: plan.priceYearly == null ? null : money(plan.priceYearly),
    currency: plan.currency,
    purchasable: !!plan.dodoProductId,
    maxLocations: limitOrNull(plan.maxLocations),
    maxTeamMembers: limitOrNull(plan.maxTeamMembers),
    maxOrdersPerMonth: limitOrNull(plan.maxOrdersPerMonth),
    features: toFeatures(plan.features),
    sortOrder: plan.sortOrder,
  };
}

export function toSubscriptionDto(
  sub: Subscription & { plan: SubscriptionPlan },
): SubscriptionDto {
  return {
    id: sub.id,
    status: sub.status,
    plan: toPlanDto(sub.plan),
    currentPeriodStart: sub.currentPeriodStart,
    currentPeriodEnd: sub.currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    canceledAt: sub.canceledAt ?? null,
    trialStart: sub.trialStart ?? null,
    trialEnd: sub.trialEnd ?? null,
  };
}

export function toUsageDto(usage: UsageStats): UsageStatsDto {
  return {
    ordersThisMonth: usage.ordersThisMonth,
    orderLimit: limitOrNull(usage.orderLimit),
    locationsCount: usage.locationsCount,
    locationLimit: limitOrNull(usage.locationLimit),
    teamMembersCount: usage.teamMembersCount,
    largestTeamSize: usage.largestTeamSize,
    teamMemberLimit: limitOrNull(usage.teamMemberLimit),
    periodStart: usage.periodStart,
    periodEnd: usage.periodEnd,
  };
}
