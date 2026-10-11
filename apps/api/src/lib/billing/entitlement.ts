import { planSlugToTier, type FeatureTier } from '@ocopus/domain';
import type { Prisma, Subscription, SubscriptionPlan } from '@prisma/client';
import { conversionKeepsTrial } from './rzp-billing';
import {
  GATEWAY_BILLED_WHERE,
  hasGatewaySubscription,
  isDodoRow,
} from './gateway-billed';

/**
 * The one plan resolver (platform-admin brief §3.1). Every reader of "what may
 * this business do" goes through `resolveEntitlement`: the feature guard (via
 * the cached business access state), the order counter, team seats, the
 * billing routes, API keys and the franchise gate. It replaces the three
 * readers that disagreed (BE-PA-11).
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

/** Statuses that make a row the business's live row (partial unique index). */
export const LIVE_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'on_hold',
] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

export const SUBSCRIPTION_STATUSES = [
  ...LIVE_STATUSES,
  'canceled',
  'expired',
  'failed',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_SOURCES = [
  'free',
  'trial',
  'dodo',
  'razorpay',
  'comp',
  'admin',
] as const;
export type SubscriptionSource = (typeof SUBSCRIPTION_SOURCES)[number];

/**
 * What the business is entitled to now:
 * - `paid`: a gateway (Dodo or Razorpay) subscription in good standing
 *   (incl. cancel scheduled until its period end);
 * - `comp`: a complimentary plan (migration or admin) until `compUntil`;
 * - `trial`: the app-side trial until `trialEndsAt`;
 * - `grace`: past due, full access until Dodo's grace ends (`pastDueEndsAt`);
 * - `free`: everything else, including no row at all (never "allowed", BE-PA-08).
 */
export type EntitlementKind = 'paid' | 'comp' | 'trial' | 'grace' | 'free';

/** Free-plan limits when the database has no `free` plan row (fail closed). */
export const FREE_PLAN_FALLBACK = {
  slug: 'free',
  displayName: 'Free',
  maxTeamMembers: 2,
  maxOrdersPerMonth: 300,
  aiMessagesPerPeriod: 0,
  aiTrialMessages: 0,
} as const;

export interface PlanRef {
  id: string | null;
  slug: string;
  displayName: string;
  maxTeamMembers: number;
  maxOrdersPerMonth: number;
  /** Assistant messages per business-local month (-1 unlimited, BE-AI-05). */
  aiMessagesPerPeriod: number;
  /** Assistant messages for the whole app-side trial on this plan. */
  aiTrialMessages: number;
}

export interface Entitlement {
  restaurantId: string;
  /** The row the answer came from; null when the business has none. */
  subscriptionId: string | null;
  /** The row's own plan (what it's billed for), even when not entitled. */
  rowPlan: PlanRef;
  /** The plan the business may use now. */
  plan: PlanRef;
  tier: FeatureTier;
  entitled: EntitlementKind;
  status: SubscriptionStatus | 'none';
  source: SubscriptionSource | 'none';
  periodStart: Date | null;
  periodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  pendingPlan: PlanRef | null;
  pendingPlanEffectiveAt: Date | null;
  trialEndsAt: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  /** A gateway subscription (Dodo or Razorpay) backs the row. */
  hasGatewaySubscription: boolean;
  /** Dodo specifically: the only rows Dodo's API (portal, PATCH) applies to. */
  hasDodoSubscription: boolean;
  dodoCustomerId: string | null;
  billingUserId: string | null;
  /**
   * `-1` = unlimited (storage sentinel); the API maps it to `null`.
   * `aiMessages` is the assistant allowance for the current period: the
   * plan's trial allowance while trialling, its monthly one otherwise.
   */
  limits: { teamMembers: number; ordersPerMonth: number; aiMessages: number };
}

export type SubscriptionWithPlans = Subscription & {
  plan: SubscriptionPlan;
  pendingPlan?: SubscriptionPlan | null;
};

export function toPlanRef(
  plan: Pick<
    SubscriptionPlan,
    | 'id'
    | 'slug'
    | 'displayName'
    | 'maxTeamMembers'
    | 'maxOrdersPerMonth'
    | 'aiMessagesPerPeriod'
    | 'aiTrialMessages'
  >,
): PlanRef {
  return {
    id: plan.id,
    slug: plan.slug,
    displayName: plan.displayName,
    maxTeamMembers: plan.maxTeamMembers,
    maxOrdersPerMonth: plan.maxOrdersPerMonth,
    // `?? 0` for rows read through a narrower select or a stub: no
    // allowance is the fail-closed answer.
    aiMessagesPerPeriod: plan.aiMessagesPerPeriod ?? 0,
    aiTrialMessages: plan.aiTrialMessages ?? 0,
  };
}

export const FALLBACK_FREE_PLAN_REF: PlanRef = {
  id: null,
  ...FREE_PLAN_FALLBACK,
};

function isBefore(a: Date | null | undefined, now: Date): boolean {
  return !!a && now.getTime() < a.getTime();
}

/** What a row grants at `now` (pure; the unit tests drive every §4 state). */
export function entitlementKindOf(
  row: Pick<
    Subscription,
    | 'status'
    | 'source'
    | 'trialEnd'
    | 'compUntil'
    | 'pastDueEndsAt'
    | 'cancelAtPeriodEnd'
    | 'currentPeriodEnd'
    | 'dodoSubscriptionId'
    | 'razorpaySubscriptionId'
  > &
    Partial<Pick<Subscription, 'metadata' | 'pendingRzpSubscriptionId'>>,
  now: Date,
): EntitlementKind {
  switch (row.status) {
    case 'trialing':
      // An approved AutoPay conversion keeps the trial until Razorpay's
      // first debit opens the paid row (D5), at most 48 h past its end.
      return isBefore(row.trialEnd, now) || conversionKeepsTrial(row, now)
        ? 'trial'
        : 'free';
    case 'past_due':
      // Without Dodo's grace end we keep access: Dodo moves the row to
      // on_hold when grace is over, and that event is what drops it.
      return !row.pastDueEndsAt || isBefore(row.pastDueEndsAt, now)
        ? 'grace'
        : 'free';
    case 'on_hold':
      return 'free';
    case 'active':
      if (row.source === 'free') return 'free';
      if (row.source === 'comp' || row.source === 'admin') {
        return isBefore(row.compUntil, now) ? 'comp' : 'free';
      }
      if (row.source === 'trial') {
        return isBefore(row.trialEnd, now) ? 'trial' : 'free';
      }
      if (row.cancelAtPeriodEnd && row.currentPeriodEnd) {
        return isBefore(row.currentPeriodEnd, now) ? 'paid' : 'free';
      }
      return 'paid';
    case 'canceled':
      // A cancel the gateway executed keeps the plan until the period the
      // owner paid for ends (§4 step 9; a mandate cancelled from the UPI app).
      return hasGatewaySubscription(row) && isBefore(row.currentPeriodEnd, now)
        ? 'paid'
        : 'free';
    default:
      return 'free';
  }
}

/**
 * Pure resolution from the candidate row (or none) and the Free plan.
 */
export function entitlementFromRow(
  restaurantId: string,
  row: SubscriptionWithPlans | null,
  freePlan: PlanRef,
  now: Date,
): Entitlement {
  if (!row) {
    return {
      restaurantId,
      subscriptionId: null,
      rowPlan: freePlan,
      plan: freePlan,
      tier: 'FREE',
      entitled: 'free',
      status: 'none',
      source: 'none',
      periodStart: null,
      periodEnd: null,
      cancelAtPeriodEnd: false,
      pendingPlan: null,
      pendingPlanEffectiveAt: null,
      trialEndsAt: null,
      compUntil: null,
      pastDueEndsAt: null,
      hasGatewaySubscription: false,
      hasDodoSubscription: false,
      dodoCustomerId: null,
      billingUserId: null,
      limits: {
        teamMembers: freePlan.maxTeamMembers,
        ordersPerMonth: freePlan.maxOrdersPerMonth,
        aiMessages: freePlan.aiMessagesPerPeriod,
      },
    };
  }
  const entitled = entitlementKindOf(row, now);
  const rowPlan = toPlanRef(row.plan);
  const plan = entitled === 'free' ? freePlan : rowPlan;
  return {
    restaurantId,
    subscriptionId: row.id,
    rowPlan,
    plan,
    tier: entitled === 'free' ? 'FREE' : planSlugToTier(plan.slug),
    entitled,
    status: row.status as SubscriptionStatus,
    source: row.source as SubscriptionSource,
    periodStart: row.currentPeriodStart,
    periodEnd: row.currentPeriodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    pendingPlan: row.pendingPlan ? toPlanRef(row.pendingPlan) : null,
    pendingPlanEffectiveAt: row.pendingPlanEffectiveAt,
    trialEndsAt: row.trialEnd,
    compUntil: row.compUntil,
    pastDueEndsAt: row.pastDueEndsAt,
    hasGatewaySubscription: hasGatewaySubscription(row),
    hasDodoSubscription: isDodoRow(row),
    dodoCustomerId: row.dodoCustomerId,
    billingUserId: row.billingUserId,
    limits: {
      teamMembers: plan.maxTeamMembers,
      ordersPerMonth: plan.maxOrdersPerMonth,
      aiMessages:
        entitled === 'trial' ? plan.aiTrialMessages : plan.aiMessagesPerPeriod,
    },
  };
}

export type EntitlementPrisma = {
  subscription: Pick<Prisma.TransactionClient['subscription'], 'findMany'>;
  subscriptionPlan: Pick<
    Prisma.TransactionClient['subscriptionPlan'],
    'findUnique'
  >;
};

export async function loadFreePlanRef(
  prisma: EntitlementPrisma,
): Promise<PlanRef> {
  const free = await prisma.subscriptionPlan.findUnique({
    where: { slug: 'free' },
  });
  return free ? toPlanRef(free) : FALLBACK_FREE_PLAN_REF;
}

/**
 * The row that decides a business's entitlement: its live row, else a
 * cancelled gateway-billed row still inside the paid period (§4 step 9).
 */
export async function loadEntitlementRow(
  prisma: EntitlementPrisma,
  restaurantId: string,
  now: Date,
): Promise<SubscriptionWithPlans | null> {
  const rows = (await prisma.subscription.findMany({
    where: {
      restaurantId,
      OR: [
        { status: { in: [...LIVE_STATUSES] } },
        {
          status: 'canceled',
          source: GATEWAY_BILLED_WHERE,
          currentPeriodEnd: { gt: now },
        },
      ],
    },
    include: { plan: true, pendingPlan: true },
    orderBy: { createdAt: 'desc' },
    take: 2,
  })) as SubscriptionWithPlans[];
  return (
    rows.find((r) => (LIVE_STATUSES as readonly string[]).includes(r.status)) ??
    rows[0] ??
    null
  );
}

/**
 * Resolve a business's entitlement. Works with the root client or inside a
 * transaction (`tx`). Uncached: callers that cache (the feature guard's
 * access state) are invalidated per business by `invalidateBusinessBilling`.
 */
export async function resolveEntitlement(
  prisma: EntitlementPrisma,
  restaurantId: string,
  now: Date = new Date(),
): Promise<Entitlement> {
  const [row, freePlan] = await Promise.all([
    loadEntitlementRow(prisma, restaurantId, now),
    loadFreePlanRef(prisma),
  ]);
  // A cancelled row's plan outlives it only while paid for; a live Free row
  // and a lapsed one both answer Free.
  if (
    row &&
    !(LIVE_STATUSES as readonly string[]).includes(row.status) &&
    entitlementKindOf(row, now) === 'free'
  ) {
    return entitlementFromRow(restaurantId, null, freePlan, now);
  }
  return entitlementFromRow(restaurantId, row, freePlan, now);
}

/** `-1` → `null` (unlimited); otherwise the number (0 = not included). */
export function limitForApi(limit: number): number | null {
  return limit === -1 ? null : limit;
}
