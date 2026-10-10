import {
  TRIAL_INELIGIBLE_COPY,
  USAGE_METRICS,
  USAGE_METRIC_LIMIT,
  businessPlanAction,
  isFreePlan,
  type BusinessBilling,
  type BusinessPlanAction,
  type Plan,
} from '@ocopus/client-core';
import { planFeatureLabel } from '@ocopus/domain';
import { METRIC_COPY, billingDate, gstSuffix, paise, planPrice } from './copy';

/**
 * pa22 as plain values (platform-admin §4), so every state is unit-tested:
 * the summary's price line and facts, and what each plan card offers. The
 * components only render these.
 */

export type GstFlags = { pricesTaxExclusive: boolean; gstRatePercent: number } | null;

export interface SummaryFact {
  readonly label: string;
  readonly value: string;
}

/** What the plan includes, as one phrase ("2 team members, 100 orders a month"). */
export function planIncludes(plan: Plan): string {
  return USAGE_METRICS.map((m) => {
    const limit = plan.limits[USAGE_METRIC_LIMIT[m]];
    return limit.kind === 'not-included'
      ? null
      : METRIC_COPY[m].limit(limit.kind === 'unlimited' ? null : limit.max);
  })
    .filter(Boolean)
    .join(', ');
}

function planAdds(plan: Plan, over: Plan): string {
  const labels = Object.entries(plan.features)
    .filter(([key, value]) => value && !over.features[key])
    .map(([key, value]) => planFeatureLabel(key, value))
    .filter((l): l is string => !!l);
  return labels.length ? labels.join(', ') : planIncludes(plan);
}

/** The monthly price line under the plan name; null = no charge. */
export function summaryPrice(b: BusinessBilling, plans: readonly Plan[]): string | null {
  if (!b.hasPaidSubscription) return null;
  const billed = plans.find((p) => p.slug === b.billedPlan.slug);
  if (billed) return planPrice(billed);
  return b.recurringAmountPaise !== null ? paise(b.recurringAmountPaise, b.currency) : null;
}

/** The facts beside the plan, for the state this business is in. */
export function summaryFacts(
  b: BusinessBilling,
  plans: readonly Plan[],
  gst: GstFlags = null,
): SummaryFact[] {
  const list: SummaryFact[] = [];
  const end = b.currentPeriodEnd ? billingDate(b.currentPeriodEnd) : null;
  const start = b.currentPeriodStart ? billingDate(b.currentPeriodStart) : null;
  const current = plans.find((p) => p.slug === b.plan.slug) ?? null;
  const free = b.entitled === 'free' && !b.hasPaidSubscription;

  if (b.status === 'on_hold') {
    list.push({
      label: 'Payment',
      value: `Renewals of ${b.billedPlan.displayName} stopped after failed charges`,
    });
    list.push({ label: 'Now', value: 'Free plan; paid features are read-only' });
    if (b.graceExpiresAt) {
      list.push({ label: 'Read-only until', value: billingDate(b.graceExpiresAt) });
    }
  } else if (b.status === 'past_due') {
    list.push({ label: 'Payment', value: 'The last charge failed' });
    if (b.pastDueEndsAt) {
      list.push({ label: 'Full access until', value: billingDate(b.pastDueEndsAt) });
    }
  } else if (b.entitled === 'trial' && b.trialEndsAt) {
    list.push({ label: 'Trial ends', value: billingDate(b.trialEndsAt) });
    list.push({ label: 'Then', value: 'Free, unless you choose a plan' });
    list.push({ label: 'Card', value: 'Not needed for the trial' });
  } else if (b.entitled === 'comp' && b.compUntil) {
    list.push({ label: 'Free until', value: billingDate(b.compUntil) });
    list.push({ label: 'Then', value: 'Free, unless you choose a plan' });
  } else if (b.cancelAtPeriodEnd && end) {
    list.push({ label: 'Ends on', value: end });
    list.push({ label: 'Then', value: 'Free, unless you keep the plan' });
  } else if (b.pendingPlan && b.pendingPlanEffectiveAt) {
    list.push({
      label: 'Scheduled',
      value: `Changes to ${b.pendingPlan.displayName} on ${billingDate(b.pendingPlanEffectiveAt)}`,
    });
    if (start && end) list.push({ label: 'This period', value: `${start} – ${end}` });
  } else if (b.hasPaidSubscription) {
    if (end) list.push({ label: 'Renews on', value: end });
    if (start && end) list.push({ label: 'This period', value: `${start} – ${end}` });
  }

  if (free && current) {
    list.push({ label: 'Includes', value: planIncludes(current) });
    if (b.trialIneligibleReason && b.status !== 'on_hold') {
      list.push({ label: 'No free trial', value: TRIAL_INELIGIBLE_COPY[b.trialIneligibleReason] });
    }
    const next = plans.find((p) => p.sortOrder > current.sortOrder && !isFreePlan(p)) ?? null;
    if (next) {
      const suffix = gstSuffix(gst);
      list.push({
        label: `${next.name} adds`,
        value: `${planAdds(next, current)}, for ${planPrice(next)} a month${suffix ? ` ${suffix}` : ''}`,
      });
    }
  } else if (b.hasPaidSubscription && b.status !== 'on_hold') {
    list.push({ label: 'Billed by', value: 'Dodo Payments' });
  }
  return list;
}

export interface PlanChoice {
  readonly action: BusinessPlanAction;
  /** This card is where the business is now (the trial plan during a trial). */
  readonly marked: boolean;
  /** The badge on a marked card. */
  readonly badge: string | null;
  /** The button label, for actions that have a button. */
  readonly label: string;
  /** One plain line under the button or in its place. */
  readonly note: string | null;
}

/** What one plan card offers this business, in words (pa22, §4). */
export function planChoice(b: BusinessBilling, plan: Plan, plans: readonly Plan[]): PlanChoice {
  const action = businessPlanAction(b, plan, plans);
  const provisional = !b.hasPaidSubscription && (b.entitled === 'trial' || b.entitled === 'comp');
  const marked = provisional ? plan.slug === b.plan.slug : action.kind === 'current';
  const end = b.currentPeriodEnd ? billingDate(b.currentPeriodEnd) : null;
  const provisionalAt = b.entitled === 'trial' ? b.trialEndsAt : b.compUntil;
  const currentOrder =
    plans.find((p) => p.slug === (b.hasPaidSubscription ? b.billedPlan : b.plan).slug)?.sortOrder ??
    0;
  const move = plan.sortOrder > currentOrder ? `Upgrade to ${plan.name}` : `Switch to ${plan.name}`;

  let label = move;
  let note: string | null = null;
  switch (action.kind) {
    case 'current':
      note = provisional
        ? `Where this business goes${provisionalAt ? ` after ${billingDate(provisionalAt)}` : ''}, unless you choose a plan.`
        : 'This business is on this plan.';
      break;
    case 'checkout':
      label =
        b.entitled === 'trial' && b.plan.slug === plan.slug
          ? `Keep ${plan.name}`
          : `Choose ${plan.name}`;
      note =
        b.entitled === 'trial'
          ? 'Billing starts today; the trial ends.'
          : 'Pay by card or UPI. Billing starts today.';
      break;
    case 'upgrade':
      label = `Upgrade to ${plan.name}`;
      note = 'Starts now. The difference for this period is charged now.';
      break;
    case 'downgrade':
      label = `Switch to ${plan.name}`;
      note = end ? `From ${end}, the next billing date.` : 'From the next billing date.';
      break;
    case 'cancel':
      label = `Move to ${plan.name}`;
      note = end ? `At the end of this period, ${end}.` : 'At the end of this period.';
      break;
    case 'scheduled':
      note = action.effectiveAt
        ? `Changes to ${plan.name} on ${billingDate(action.effectiveAt)}.`
        : `Moves to ${plan.name}${end ? ` on ${end}` : ' when this period ends'}.`;
      break;
    case 'contact':
      label = 'Talk to us';
      break;
    case 'blocked':
      note = action.reason;
      break;
  }
  return {
    action,
    marked,
    badge: marked
      ? b.entitled === 'trial'
        ? 'On trial'
        : b.entitled === 'comp'
          ? 'Free for now'
          : 'Current plan'
      : null,
    label,
    note,
  };
}
