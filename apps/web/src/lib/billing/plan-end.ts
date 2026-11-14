import {
  isFreePlan,
  isGrantedPlan,
  type BusinessBilling,
  type Plan,
  type PlanLimit,
} from '@ocopus/client-core';
import {
  FEATURE_TIERS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  TIER_ORDER,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { METRIC_COPY, billingDate } from './copy';
import { featureLine, pickList, tierOwnFeatures } from './plan-features';

/**
 * CQ-28: when a free spell ends (a comp, a trial, a grant with an end date)
 * and what the business lands on, so the page says the same thing as the
 * comp-ending emails (`billing-notice.service.ts`): "each moves to the Free
 * plan unless you choose a plan".
 */
type EndInput = Pick<
  BusinessBilling,
  | 'plan'
  | 'billedPlan'
  | 'entitled'
  | 'hasPaidSubscription'
  | 'trialEndsAt'
  | 'compUntil'
  | 'grantsValidUntil'
  | 'pendingPlan'
> &
  Partial<Pick<BusinessBilling, 'grantedTier' | 'razorpay'>>;

/** The date the plan in use stops being free, or null when it isn't free. */
export function freeUntil(b: EndInput): string | null {
  if (b.hasPaidSubscription) return null;
  if (b.entitled === 'comp') return b.compUntil;
  if (b.entitled === 'trial') {
    // An approved AutoPay converts the trial: nothing is lost on that date.
    return b.razorpay?.checkout?.state === 'authorized' ? null : b.trialEndsAt;
  }
  return isGrantedPlan(b) ? b.grantsValidUntil : null;
}

/**
 * The plan the business lands on: a scheduled plan, else its own plan under
 * a grant, else Free (comp and trial both lapse to Free).
 */
export function fallbackPlan(b: EndInput, plans: readonly Plan[]): Plan | null {
  const slug = b.pendingPlan?.slug ?? (isGrantedPlan(b) ? b.billedPlan.slug : null);
  const own = slug ? plans.find((p) => p.slug === slug) : undefined;
  return own ?? plans.find((p) => isFreePlan(p)) ?? null;
}

export interface PlanEndChanges {
  /** "13 May 2027". */
  readonly date: string;
  readonly from: string;
  readonly to: string;
  /** What stops or shrinks, worded for this business type. */
  readonly lines: readonly string[];
}

/** A plan limit that gets tighter on the way down, as "Limited to …". */
function limitLines(from: Plan, to: Plan): string[] {
  const lines: string[] = [];
  const tighter = (a: PlanLimit, z: PlanLimit) =>
    z.kind === 'limited' && (a.kind === 'unlimited' || (a.kind === 'limited' && z.max < a.max))
      ? z.max
      : null;
  const bills = tighter(from.limits.maxOrdersPerMonth, to.limits.maxOrdersPerMonth);
  if (bills !== null) {
    lines.push(m.billing_end_limited({ limit: METRIC_COPY.ordersPerMonth.limit(bills) }));
  }
  const team = tighter(from.limits.maxTeamMembers, to.limits.maxTeamMembers);
  if (team !== null) {
    lines.push(m.billing_end_limited({ limit: METRIC_COPY.teamMembers.limit(team) }));
  }
  return lines;
}

/** Registry features the tiers above `to` up to `from` add, for this type. */
function lostFeatures(from: Plan, to: Plan, type: string): string[] {
  const lost = FEATURE_TIERS.filter(
    (t) => TIER_ORDER[t] > TIER_ORDER[to.tier] && TIER_ORDER[t] <= TIER_ORDER[from.tier],
  ).flatMap((t) => tierOwnFeatures(t, type));
  if (to.tier !== 'FREE') return lost.map((s) => featureLine(s, type));
  // Free keeps a few of the picks (coupons, reservations, expenses).
  const picks = lost.filter((s) => FREE_PICK_SLUGS.includes(s));
  const rest = lost.filter((s) => !FREE_PICK_SLUGS.includes(s)).map((s) => featureLine(s, type));
  return picks.length
    ? [...rest, m.billing_end_picks({ count: FREE_PICK_LIMIT, picks: pickList(type) })]
    : rest;
}

/**
 * "What changes on {date}" (CQ-28, RE-10): the features of the plan in use
 * that the fallback plan doesn't have, from the feature registry, plus the
 * limits that tighten. Null when nothing ends or nothing changes.
 */
export function planEndChanges(
  b: EndInput,
  plans: readonly Plan[],
  type: string,
): PlanEndChanges | null {
  const until = freeUntil(b);
  if (!until) return null;
  const from = plans.find((p) => p.slug === b.plan.slug);
  const to = fallbackPlan(b, plans);
  if (!from || !to) return null;
  if (TIER_ORDER[to.tier] >= TIER_ORDER[from.tier]) return null;
  const lines = [...lostFeatures(from, to, type), ...limitLines(from, to)];
  if (!lines.length) return null;
  return { date: billingDate(until), from: from.name, to: to.name, lines };
}
