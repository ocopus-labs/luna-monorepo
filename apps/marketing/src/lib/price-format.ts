import { formatCount, formatMoney, type Plan, type PlanLimit } from '@ocopus/client-core';

/**
 * Plan amounts and limits as shown (brief §2.3). Shared by the static pages
 * and the browser revalidation, so both render the same string.
 */

/** "₹2,499" (whole rupees drop the paise), "Free" for zero. */
export function priceLabel(plan: Pick<Plan, 'priceMonthly' | 'currency'>): string {
  if (/^0+(?:\.0+)?$/.test(plan.priceMonthly)) return 'Free';
  return formatMoney(plan.priceMonthly, plan.currency).replace(/\.00$/, '');
}

export function limitLabel(limit: PlanLimit): string {
  if (limit.kind === 'unlimited') return 'Unlimited';
  if (limit.kind === 'not-included') return 'Not included';
  return formatCount(limit.max);
}
