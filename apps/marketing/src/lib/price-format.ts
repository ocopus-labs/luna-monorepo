import { formatCount, formatMoney, isFreePlan, yearlyPerMonth, type Plan, type PlanLimit } from '@ocopus/client-core';

/**
 * Plan amounts and limits as shown (brief §2.3). Shared by the static pages
 * and the browser revalidation, so both render the same string.
 */

type PricedPlan = Pick<Plan, 'slug' | 'priceMonthly' | 'currency'> & Partial<Pick<Plan, 'tier' | 'contactSales' | 'listPriceYearly'>>;

/** "₹2,499" (whole rupees drop the paise). */
export const money = (amount: string, currency: string): string => formatMoney(amount, currency).replace(/\.00$/, '');

/**
 * The monthly price: "₹2,499", "Free" on the Free plan, "Contact us" for a
 * plan with no self-serve price (Enterprise is stored as 0, which is not free).
 */
export function priceLabel(plan: PricedPlan): string {
  if (plan.contactSales) return 'Contact us';
  if (isFreePlan(plan)) return 'Free';
  return money(plan.priceMonthly, plan.currency);
}

export type Interval = 'yearly' | 'monthly';

/** One interval's price on a plan column. */
export interface PriceView {
  /** The big figure: "₹249", "Free", "Contact us". */
  readonly amount: string;
  /** Show "/ month" beside it. */
  readonly perMonth: boolean;
  /** The quiet line under it. */
  readonly detail: string;
}

/**
 * Yearly shows the published yearly price as whole rupees a month ("₹249 a
 * month, billed yearly", 2,990 / 12 rounded down, client-core's integer
 * maths) with the yearly total. Display only: checkout is monthly until
 * yearly billing opens (D10), and the page says so. A plan without a yearly
 * list price shows its monthly price on both.
 */
export function priceView(plan: PricedPlan, interval: Interval): PriceView {
  if (plan.contactSales) return { amount: 'Contact us', perMonth: false, detail: 'Priced with you, for groups and chains.' };
  if (isFreePlan(plan)) return { amount: 'Free', perMonth: false, detail: 'No card, no time limit.' };
  const perMonth = interval === 'yearly' ? yearlyPerMonth(plan.listPriceYearly) : null;
  if (perMonth && plan.listPriceYearly) {
    return {
      amount: money(perMonth, plan.currency),
      perMonth: true,
      detail: `Billed yearly, ${money(plan.listPriceYearly, plan.currency)} a year.`,
    };
  }
  return { amount: money(plan.priceMonthly, plan.currency), perMonth: true, detail: 'Billed monthly.' };
}

export function limitLabel(limit: PlanLimit): string {
  if (limit.kind === 'unlimited') return 'Unlimited';
  if (limit.kind === 'not-included') return 'Not included';
  return formatCount(limit.max);
}
