import type { BusinessUsageView, Plan, PlanLimit, UsageMetric } from './model';
import { USAGE_METRICS, USAGE_METRIC_LIMIT } from './model';

/**
 * Plan and usage rules shared by the per-business billing screens (the
 * business-level rules are in `src/billing`). Money is never computed here:
 * prices stay the API's decimal strings.
 */

/** A plan with no price (`free`, or `0`/`0.00`). */
export function isFreePlan(plan: Pick<Plan, 'slug' | 'priceMonthly'>): boolean {
  return plan.slug === 'free' || /^0+(?:\.0+)?$/.test(plan.priceMonthly);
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
