import type { BusinessUsageView, Plan, PlanLimit, UsageMetric } from './model';
import { USAGE_METRICS, USAGE_METRIC_LIMIT } from './model';

/**
 * Plan and usage rules shared by the per-business billing screens (the
 * business-level rules are in `src/billing`). Money is never computed here:
 * prices stay the API's decimal strings.
 */

/**
 * The Free plan: `free`, or a zero price on the FREE tier. A paid tier with
 * no self-serve price (Enterprise, `contactSales`, priced "0.00") is not free.
 */
export function isFreePlan(
  plan: Pick<Plan, 'slug' | 'priceMonthly'> & Partial<Pick<Plan, 'tier' | 'contactSales'>>,
): boolean {
  if (plan.contactSales) return false;
  if (plan.tier && plan.tier !== 'FREE') return false;
  return plan.slug === 'free' || /^0+(?:\.0+)?$/.test(plan.priceMonthly);
}

/**
 * How the plan cards show prices. Display only: checkout is monthly while
 * yearly billing is closed (D10), whichever interval is shown.
 */
export type BillingInterval = 'monthly' | 'yearly';

/**
 * A yearly price as a whole-rupee monthly figure for "₹249/mo billed
 * yearly": the yearly decimal over 12, rounded down to the whole unit (2,990
 * → 249, never 249.17 or a rounded-up 250). Integer maths on the minor
 * units, so no float creeps in. Null for a missing or unparseable price.
 */
export function yearlyPerMonth(yearly: string | null | undefined): string | null {
  const minor = minorUnits(yearly);
  if (minor === null) return null;
  return `${(minor / 12n / 100n).toString()}.00`;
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
 * BIL-FR-17: each limit this business's usage would exceed on `plan`.
 * Without usage there is nothing to warn about.
 */
export function exceededLimits(plan: Plan, usage: BusinessUsageView | null): ExceededLimit[] {
  if (!usage) return [];
  return USAGE_METRICS.flatMap((metric): ExceededLimit[] => {
    const limit = plan.limits[USAGE_METRIC_LIMIT[metric]];
    const used = usage.meters[metric].used;
    if (limit.kind === 'unlimited') return [];
    if (limit.kind === 'not-included') return used > 0 ? [{ metric, used, limit }] : [];
    return used > limit.max ? [{ metric, used, limit }] : [];
  });
}

// ── Result page (BIL-FR-08) ────────────────────────────────────────────

/** Poll delays after landing on the result page: 1 s, 2 s, 4 s … at most 15 s. */
export function resultPollDelay(attempt: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, attempt));
}

/** Stop polling after this long and say "Still processing". */
export const RESULT_POLL_BUDGET_MS = 120_000;

function minorUnits(decimal: string | null | undefined): bigint | null {
  const m = decimal ? /^(\d+)(?:\.(\d{1,2}))?$/.exec(decimal.trim()) : null;
  return m ? BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0') : null;
}

/**
 * How many months a year the yearly list price saves over twelve monthly
 * payments ("2 months free" when yearly = 10 x monthly). Only a whole number
 * of months counts; anything else (or a missing price) is null, so a screen
 * never claims a saving it can't back.
 */
export function yearlySavingMonths(
  monthly: string | null | undefined,
  yearly: string | null | undefined,
): number | null {
  const m = minorUnits(monthly);
  const y = minorUnits(yearly);
  if (m === null || y === null || m <= 0n || y <= 0n) return null;
  const saved = m * 12n - y;
  if (saved <= 0n || saved % m !== 0n) return null;
  return Number(saved / m);
}
