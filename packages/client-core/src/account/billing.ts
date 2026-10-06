import type { AccountUsage, Plan, PlanLimit, Subscription, UsageMetric } from './model';
import { USAGE_METRICS, USAGE_METRIC_LIMIT } from './model';

/**
 * Billing rules (PRD 18 §5.6) as pure functions, so the screens only render
 * their answers and the safety rules are unit-tested. Money is never
 * computed here: prices stay the API's decimal strings.
 */

/** Statuses in which a paid plan counts as held (BIL-FR-03). */
const HELD_STATUSES = new Set(['active', 'past_due', 'trialing']);

/** A plan with no price (`free`, or `0`/`0.00`). */
export function isFreePlan(plan: Pick<Plan, 'slug' | 'priceMonthly'>): boolean {
  return plan.slug === 'free' || /^0+(?:\.0+)?$/.test(plan.priceMonthly);
}

/** The user holds a paid subscription right now. */
export function holdsPaidPlan(me: Pick<Subscription, 'status' | 'plan'>): boolean {
  return !isFreePlan(me.plan) && HELD_STATUSES.has(me.status);
}

/**
 * BIL-FR-03 (release gate): checkout may only start when the user holds no
 * paid subscription. Anything else goes through change-plan.
 */
export function canStartCheckout(me: Pick<Subscription, 'status' | 'plan'>): boolean {
  return !holdsPaidPlan(me);
}

/**
 * BIL-FR-02: a `checkoutUrl` from change-plan is followed only when the
 * current subscription is free or canceled; otherwise following it would
 * open a second subscription (IDT-11).
 */
export function mayFollowChangePlanCheckout(me: Pick<Subscription, 'status' | 'plan'>): boolean {
  return isFreePlan(me.plan) || me.status === 'canceled';
}

export type PlanAction =
  /** This is the plan the user is on. */
  | { readonly kind: 'current' }
  /** Moving here starts a Dodo checkout (no paid plan held). */
  | { readonly kind: 'checkout' }
  /** Moving here changes the paid plan in place (Dodo prorates now, BIL-FR-06). */
  | { readonly kind: 'change' }
  /** Moving to free = cancel at period end (BIL-FR-05). */
  | { readonly kind: 'cancel' }
  /** Free is already scheduled: the paid plan ends on the period end. */
  | { readonly kind: 'scheduled' }
  /** Not purchasable online: contact us (BIL-FR-12). */
  | { readonly kind: 'contact' }
  /** Plan changes are blocked; `reason` says why (BIL-FR-04). */
  | { readonly kind: 'blocked'; readonly reason: string };

export function planAction(
  me: Subscription,
  target: Plan,
  pendingTarget?: string | null,
): PlanAction {
  if (target.slug === me.plan.slug && me.status !== 'canceled') return { kind: 'current' };
  if (me.status === 'past_due') {
    return { kind: 'blocked', reason: 'Update your payment method before changing plans.' };
  }
  if (pendingTarget) {
    return { kind: 'blocked', reason: 'A plan change is still being confirmed.' };
  }
  if (isFreePlan(target)) {
    if (isFreePlan(me.plan)) return { kind: 'current' };
    return me.cancelAtPeriodEnd ? { kind: 'scheduled' } : { kind: 'cancel' };
  }
  if (target.purchasable === false) return { kind: 'contact' };
  return canStartCheckout(me) ? { kind: 'checkout' } : { kind: 'change' };
}

/** A limit as one short phrase: "Unlimited", "Not included", "5". */
export function limitText(limit: PlanLimit): string {
  switch (limit.kind) {
    case 'unlimited':
      return 'Unlimited';
    case 'not-included':
      return 'Not included';
    default:
      return String(limit.max);
  }
}

/**
 * What a meter shows (BIL-FR-13). `bar` is null for unlimited and
 * not-included metrics, so a screen can't draw a 0/0 bar or a percentage.
 */
export interface MeterView {
  readonly kind: PlanLimit['kind'];
  readonly used: number;
  readonly text: string;
  readonly bar: { readonly value: number; readonly max: number; readonly percent: number } | null;
  readonly state: 'ok' | 'near' | 'at' | 'over';
}

export function meterView(used: number, limit: PlanLimit): MeterView {
  if (limit.kind === 'unlimited') {
    return { kind: 'unlimited', used, text: `${used} · Unlimited`, bar: null, state: 'ok' };
  }
  if (limit.kind === 'not-included') {
    return {
      kind: 'not-included',
      used,
      text: 'Not included',
      bar: null,
      state: used > 0 ? 'over' : 'ok',
    };
  }
  const percent = Math.round((Math.min(used, limit.max) / limit.max) * 100);
  const state =
    used > limit.max ? 'over' : used === limit.max ? 'at' : used / limit.max >= 0.8 ? 'near' : 'ok';
  return {
    kind: 'limited',
    used,
    text: `${used} of ${limit.max}`,
    bar: { value: Math.min(used, limit.max), max: limit.max, percent },
    state,
  };
}

export interface ExceededLimit {
  readonly metric: UsageMetric;
  readonly used: number;
  readonly limit: PlanLimit;
}

/**
 * BIL-FR-17: each limit the user's current usage would exceed on `plan`.
 * Without usage there is nothing to warn about.
 */
export function exceededLimits(plan: Plan, usage: AccountUsage | null): ExceededLimit[] {
  if (!usage) return [];
  return USAGE_METRICS.flatMap((metric): ExceededLimit[] => {
    const limit = plan.limits[USAGE_METRIC_LIMIT[metric]];
    const used = usage.meters[metric].used;
    if (limit.kind === 'unlimited') return [];
    if (limit.kind === 'not-included') return used > 0 ? [{ metric, used, limit }] : [];
    return used > limit.max ? [{ metric, used, limit }] : [];
  });
}

export type StatusTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral';

/** The status pill for the plan summary (BIL-FR-01): every status has a label. */
export function subscriptionStatusView(
  me: Pick<Subscription, 'status' | 'cancelAtPeriodEnd' | 'plan'>,
): {
  label: string;
  tone: StatusTone;
} {
  if (me.status === 'past_due') return { label: 'Payment failed', tone: 'destructive' };
  if (me.status === 'canceled') return { label: 'Canceled', tone: 'neutral' };
  if (me.cancelAtPeriodEnd) return { label: 'Cancellation scheduled', tone: 'warning' };
  if (me.status === 'trialing') return { label: 'Trial', tone: 'info' };
  if (me.status === 'active')
    return { label: isFreePlan(me.plan) ? 'Free' : 'Active', tone: 'success' };
  return { label: me.status.replace(/_/g, ' '), tone: 'neutral' };
}

// ── Result page (BIL-FR-08) ────────────────────────────────────────────

/** Poll delays after landing on the result page: 1 s, 2 s, 4 s … at most 15 s. */
export function resultPollDelay(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, attempt));
}

/** Stop polling after this long and say "Still processing". */
export const RESULT_POLL_BUDGET_MS = 120_000;

export type ResultOutcome =
  | { readonly kind: 'confirmed'; readonly plan: Plan }
  | { readonly kind: 'payment-failed' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'timeout' };

const FAILED_PARAMS = new Set(['failed', 'failure', 'declined', 'expired']);
const CANCELLED_PARAMS = new Set(['cancelled', 'canceled', 'abandoned']);

/**
 * Decide the result page's state. Success needs the target plan on the
 * server (an upgrade from a paid plan never shows the old plan as success);
 * Dodo's own `status` param short-circuits a failed or abandoned checkout;
 * running out of time is "still processing", never "cancelled".
 */
export function resultOutcome(input: {
  me: Subscription | null;
  target: string | null;
  dodoStatus: string | null;
  elapsedMs: number;
}): ResultOutcome {
  const dodo = input.dodoStatus?.toLowerCase() ?? null;
  if (dodo && FAILED_PARAMS.has(dodo)) return { kind: 'payment-failed' };
  if (dodo && CANCELLED_PARAMS.has(dodo)) return { kind: 'cancelled' };
  const me = input.me;
  if (me) {
    if (me.status === 'past_due') return { kind: 'payment-failed' };
    const reached = input.target
      ? me.plan.slug === input.target
      : !isFreePlan(me.plan) && me.status === 'active';
    if (reached && me.status !== 'canceled') return { kind: 'confirmed', plan: me.plan };
  }
  return input.elapsedMs >= RESULT_POLL_BUDGET_MS ? { kind: 'timeout' } : { kind: 'pending' };
}
