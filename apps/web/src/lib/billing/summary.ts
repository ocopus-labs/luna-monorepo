import {
  TRIAL_INELIGIBLE_COPY,
  type BillingInterval,
  USAGE_METRICS,
  USAGE_METRIC_LIMIT,
  businessPlanAction,
  isFreePlan,
  isGrantedPlan,
  type BusinessBilling,
  type BusinessPlanAction,
  type Plan,
} from '@ocopus/client-core';
import { METRIC_COPY, billingDate, gstSuffix, paise, planPrice } from './copy';
import { planBlurb, tierFeatures } from './plan-features';
import { fallbackPlan, freeUntil } from './plan-end';
import { m } from '@ocopus/i18n/messages';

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

/** What the plan includes, as one phrase ("2 team members, 300 bills a month"). */
export function planIncludes(plan: Plan): string {
  return USAGE_METRICS.map((metric) => {
    const limit = plan.limits[USAGE_METRIC_LIMIT[metric]];
    return limit.kind === 'not-included'
      ? null
      : METRIC_COPY[metric].limit(limit.kind === 'unlimited' ? null : limit.max);
  })
    .filter(Boolean)
    .join(', ');
}

/** What a tier adds, from the registry ("QR ordering at the table, Coupons, …"). */
function planAdds(plan: Plan, businessType: string): string {
  const blurb = planBlurb(plan, businessType);
  if (blurb) return blurb;
  const lines = tierFeatures(plan.tier, businessType).lines;
  if (!lines.length) return planIncludes(plan);
  const [first, ...rest] = lines;
  return [first, ...rest.map((l) => l.charAt(0).toLowerCase() + l.slice(1))].join(', ');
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
  businessType = 'restaurant',
): SummaryFact[] {
  const list: SummaryFact[] = [];
  const end = b.currentPeriodEnd ? billingDate(b.currentPeriodEnd) : null;
  const start = b.currentPeriodStart ? billingDate(b.currentPeriodStart) : null;
  const current = plans.find((p) => p.slug === b.plan.slug) ?? null;
  const free = b.entitled === 'free' && !b.hasPaidSubscription;

  if (b.status === 'on_hold') {
    list.push({
      label: m.billing_fact_payment(),
      value: m.billing_fact_renewals_stopped({ plan: b.billedPlan.displayName }),
    });
    list.push({ label: m.billing_fact_now(), value: m.billing_fact_now_free() });
    if (b.graceExpiresAt) {
      list.push({ label: m.billing_fact_read_only_until(), value: billingDate(b.graceExpiresAt) });
    }
  } else if (b.status === 'past_due') {
    list.push({ label: m.billing_fact_payment(), value: m.billing_fact_last_failed() });
    if (b.pastDueEndsAt) {
      list.push({ label: m.billing_fact_full_access_until(), value: billingDate(b.pastDueEndsAt) });
    }
  } else if (b.entitled === 'trial' && b.trialEndsAt) {
    const approved = b.razorpay?.checkout?.state === 'authorized' ? b.razorpay.checkout : null;
    const approvedPlan = approved
      ? (plans.find((p) => p.slug === approved.planSlug)?.name ?? approved.planSlug)
      : null;
    list.push({ label: m.billing_fact_trial_ends(), value: billingDate(b.trialEndsAt) });
    if (approved && approvedPlan) {
      list.push({
        label: m.billing_fact_then(),
        value: m.billing_fact_then_autopay({
          plan: approvedPlan,
          date: billingDate(approved.firstChargeAt ?? b.trialEndsAt),
        }),
      });
    } else {
      list.push({ label: m.billing_fact_then(), value: m.billing_fact_then_free_choose() });
      list.push({ label: m.billing_fact_card(), value: m.billing_fact_card_not_needed() });
    }
  } else if (b.entitled === 'comp' && b.compUntil) {
    list.push({ label: m.billing_fact_free_until(), value: billingDate(b.compUntil) });
    list.push({ label: m.billing_fact_then(), value: m.billing_fact_then_free_choose() });
  } else if (b.cancelAtPeriodEnd && end) {
    list.push({ label: m.billing_fact_ends_on(), value: end });
    list.push({ label: m.billing_fact_then(), value: m.billing_fact_then_free_keep() });
  } else if (b.pendingPlan && b.pendingPlanEffectiveAt) {
    list.push({
      label: m.billing_fact_scheduled(),
      value: m.billing_changes_to_on({
        plan: b.pendingPlan.displayName,
        date: billingDate(b.pendingPlanEffectiveAt),
      }),
    });
    if (start && end)
      list.push({ label: m.billing_fact_this_period(), value: `${start} – ${end}` });
  } else if (b.hasPaidSubscription) {
    if (end) {
      list.push({
        label: b.gateway === 'razorpay' ? m.billing_fact_next_debit() : m.billing_fact_renews_on(),
        value: end,
      });
    }
    if (start && end)
      list.push({ label: m.billing_fact_this_period(), value: `${start} – ${end}` });
  }

  if (free && current) {
    list.push({ label: m.billing_fact_includes(), value: planIncludes(current) });
    if (b.trialIneligibleReason && b.status !== 'on_hold') {
      list.push({
        label: m.billing_fact_no_trial(),
        value: TRIAL_INELIGIBLE_COPY[b.trialIneligibleReason],
      });
    }
    const next =
      plans.find((p) => p.sortOrder > current.sortOrder && !isFreePlan(p) && !p.contactSales) ??
      null;
    if (next) {
      const suffix = gstSuffix(gst);
      list.push({
        label: m.billing_fact_adds({ plan: next.name }),
        value: suffix
          ? m.billing_fact_adds_value_gst({
              adds: planAdds(next, businessType),
              price: planPrice(next),
              gst: suffix,
            })
          : m.billing_fact_adds_value({
              adds: planAdds(next, businessType),
              price: planPrice(next),
            }),
      });
    }
  } else if (b.hasPaidSubscription && b.status !== 'on_hold') {
    if (b.gateway === 'razorpay') {
      list.push({
        label: m.billing_fact_pays_with(),
        value: b.razorpay?.mandateMasked
          ? m.billing_fact_mandate_autopay({ mandate: b.razorpay.mandateMasked })
          : m.billing_fact_autopay_razorpay(),
      });
    } else {
      list.push({ label: m.billing_fact_billed_by(), value: 'Dodo Payments' });
    }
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

/** Trial conversions start at the trial end when ≥ 24 h remain (D5). */
const TRIAL_START_MIN_MS = 24 * 3_600_000;

function checkoutNote(b: BusinessBilling, now = Date.now()): string {
  if (b.entitled === 'trial' && b.trialEndsAt) {
    const end = new Date(b.trialEndsAt).getTime();
    return end - now >= TRIAL_START_MIN_MS
      ? m.billing_checkout_note_trial({ date: billingDate(b.trialEndsAt) })
      : m.billing_checkout_note_today_trial();
  }
  return m.billing_checkout_note();
}

/** The marked card's badge: on trial, granted, free until, or current. */
function choiceBadge(b: BusinessBilling, granted: boolean): string {
  if (b.entitled === 'trial') return m.billing_badge_on_trial();
  if (granted) return m.billing_badge_granted();
  if (b.entitled === 'comp') {
    // CQ-28 (VE-22): "Your plan · free until …", even on a contact-sales plan.
    return b.compUntil
      ? m.billing_badge_yours_free_until({ date: billingDate(b.compUntil) })
      : m.billing_badge_free_now();
  }
  return m.billing_badge_current();
}

/** The card of the plan held free right now (a comp, or a grant). */
function isHeldPlan(b: BusinessBilling, plan: Plan, granted: boolean): boolean {
  const held = granted || b.entitled === 'comp';
  return held && plan.slug === b.plan.slug;
}

/**
 * CQ-28: the held plan's own note: when it ends and where the business goes,
 * as the comp-ending emails say it.
 */
function heldNote(b: BusinessBilling, plans: readonly Plan[]): string {
  const until = freeUntil(b);
  if (!until) return m.billing_choice_yours_no_charge();
  const to = fallbackPlan(b, plans)?.name ?? m.billing_price_free();
  return m.billing_choice_yours_until({ date: billingDate(until), plan: to });
}

/** The note under a card whose action is "current". */
function currentNote(
  b: BusinessBilling,
  plan: Plan,
  plans: readonly Plan[],
  s: { granted: boolean; provisional: boolean; provisionalAt: string | null },
): string {
  if (isHeldPlan(b, plan, s.granted)) return heldNote(b, plans);
  if (s.granted) {
    return b.grantsValidUntil
      ? m.billing_choice_own_plan_granted_until({
          plan: b.plan.displayName,
          date: billingDate(b.grantsValidUntil),
        })
      : m.billing_choice_own_plan_granted({ plan: b.plan.displayName });
  }
  if (s.provisional) {
    return s.provisionalAt
      ? m.billing_choice_where_goes_after({ date: billingDate(s.provisionalAt) })
      : m.billing_choice_where_goes();
  }
  return m.billing_choice_on_plan();
}

/** What one plan card offers this business, in words (pa22, §4). */
export function planChoice(b: BusinessBilling, plan: Plan, plans: readonly Plan[]): PlanChoice {
  const action = businessPlanAction(b, plan, plans);
  const provisional = !b.hasPaidSubscription && (b.entitled === 'trial' || b.entitled === 'comp');
  // A granted plan (UI-0): the card of the plan in use is marked, not Free.
  const granted = !b.hasPaidSubscription && isGrantedPlan(b);
  const marked = provisional || granted ? plan.slug === b.plan.slug : action.kind === 'current';
  const end = b.currentPeriodEnd ? billingDate(b.currentPeriodEnd) : null;
  const provisionalAt = b.entitled === 'trial' ? b.trialEndsAt : b.compUntil;
  const currentOrder =
    plans.find((p) => p.slug === (b.hasPaidSubscription ? b.billedPlan : b.plan).slug)?.sortOrder ??
    0;
  const move =
    plan.sortOrder > currentOrder
      ? m.billing_upgrade_to({ plan: plan.name })
      : m.billing_switch_to({ plan: plan.name });

  let label = move;
  let note: string | null = null;
  switch (action.kind) {
    case 'current':
      note = currentNote(b, plan, plans, { granted, provisional, provisionalAt });
      break;
    case 'checkout':
      label =
        b.entitled === 'trial' && b.plan.slug === plan.slug
          ? m.billing_keep_plan({ plan: plan.name })
          : m.billing_choose_plan({ plan: plan.name });
      note = checkoutNote(b);
      break;
    case 'upgrade':
      label = m.billing_upgrade_to({ plan: plan.name });
      note = m.billing_choice_upgrade_note();
      break;
    case 'downgrade':
      label = m.billing_switch_to({ plan: plan.name });
      note = end ? m.billing_choice_from_date({ date: end }) : m.billing_choice_from_next();
      break;
    case 'cancel':
      label = m.billing_move_to({ plan: plan.name });
      note = end ? m.billing_choice_end_period_date({ date: end }) : m.billing_choice_end_period();
      break;
    case 'scheduled':
      note = action.effectiveAt
        ? m.billing_changes_to_on_dot({ plan: plan.name, date: billingDate(action.effectiveAt) })
        : end
          ? m.billing_moves_to_on({ plan: plan.name, date: end })
          : m.billing_moves_to_period_end({ plan: plan.name });
      break;
    case 'contact':
      label = m.billing_talk_to_us();
      note = plan.fromPrice
        ? m.billing_enterprise_custom_from({ count: plan.fromPrice.customFromOutlets })
        : m.billing_contact_note();
      break;
    case 'soon':
      // The why is said once above the cards (`plansNotice`); the trial
      // card adds when the trial runs to.
      label = m.billing_upgrades_soon();
      note =
        b.entitled === 'trial' && b.plan.slug === plan.slug && provisionalAt
          ? m.billing_trial_runs_until({ date: billingDate(provisionalAt) })
          : null;
      break;
    case 'blocked':
      note = action.reason;
      break;
  }
  return {
    action,
    marked,
    badge: marked ? choiceBadge(b, granted) : null,
    label,
    note,
  };
}

/**
 * The one line above the plan cards about what can't be bought yet, said
 * once rather than on every card: paid plans nobody can buy until the new
 * payment provider, and yearly billing while it is closed (D10). Null when
 * there is nothing to say (the monthly view with every plan on sale).
 */
export function plansNotice(
  plans: readonly Plan[],
  b: BusinessBilling,
  interval: BillingInterval,
): string | null {
  const paid = plans.filter((p) => !isFreePlan(p) && !p.contactSales);
  const soon = b.canManage && paid.some((p) => p.purchasable === false);
  const yearlyClosed = interval === 'yearly' && paid.every((p) => p.priceYearly === null);
  // A business already paying keeps its billing; only say "nothing is
  // charged" where nothing is.
  const free = !b.hasPaidSubscription;
  if (soon && yearlyClosed) {
    return free ? m.billing_notice_soon_yearly_free() : m.billing_notice_soon_yearly();
  }
  if (soon) return free ? m.billing_notice_soon_free() : m.billing_notice_soon();
  if (yearlyClosed) return m.billing_notice_yearly_closed();
  return null;
}
