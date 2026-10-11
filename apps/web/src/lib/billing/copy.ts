import {
  formatDate,
  formatMoney,
  fromMinorUnits,
  isFreePlan,
  type BillingTone,
  type Plan,
  type UsageMetric,
} from '@ocopus/client-core';
import type { BadgeTone, IconName } from '@ocopus/ui';

interface MetricCopy {
  readonly label: string;
  readonly hint: string;
  /** The limit on a plan card: "15 team members", "Unlimited orders". */
  readonly limit: (max: number | null) => string;
  /** Why a plan doesn't fit this business's usage (BIL-FR-17). */
  readonly exceeded: (used: number, max: number | null) => string;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** A count with en-IN grouping ("1,840"). */
export const count = (n: number) => new Intl.NumberFormat('en-IN').format(n);

/**
 * How each metered limit is named on the billing screens (PRD 18 BIL-FR-13/17,
 * per business since platform-admin §3.8: there is no outlets meter).
 */
export const METRIC_COPY: Readonly<Record<UsageMetric, MetricCopy>> = {
  teamMembers: {
    label: 'Team',
    hint: 'People with access to this business',
    limit: (max) =>
      max === null
        ? 'Unlimited team members'
        : `${count(max)} team ${plural(max, 'member', 'members')}`,
    exceeded: (used, max) =>
      `This business has ${count(used)} ${plural(used, 'person', 'people')} on the team; ${max ? `this plan allows ${count(max)}` : 'this plan doesn’t include a team'}.`,
  },
  ordersPerMonth: {
    label: 'Orders this month',
    hint: 'Counted per calendar month',
    limit: (max) =>
      max === null ? 'Unlimited orders' : `${count(max)} ${plural(max, 'order', 'orders')} a month`,
    exceeded: (used, max) =>
      `This business has ${count(used)} ${plural(used, 'order', 'orders')} this month; ${max ? `this plan allows ${count(max)} a month` : 'this plan doesn’t include orders'}.`,
  },
};

/** `formatMoney` over integer paise, never arithmetic in the app. */
export function paise(amount: number, currency = 'INR'): string {
  return formatMoney(fromMinorUnits(BigInt(Math.round(amount)), currency), currency);
}

/** A plan's monthly price as the API sent it ("₹2,499.00"), or "Free". */
export function planPrice(plan: Pick<Plan, 'slug' | 'priceMonthly' | 'currency'>): string {
  return isFreePlan(plan) ? 'Free' : formatMoney(plan.priceMonthly, plan.currency);
}

/** "+ 18% GST", only when the products are tax-exclusive (platform-admin §3.7). */
export function gstSuffix(catalog: { pricesTaxExclusive: boolean; gstRatePercent: number } | null) {
  return catalog?.pricesTaxExclusive ? `+ ${catalog.gstRatePercent}% GST` : null;
}

/** Dates on the billing screens: client-core's formatter, Asia/Kolkata. */
export const billingDate = (iso: string) => formatDate(iso);

/** The business type's glyph in billing lists. */
export function typeIcon(type: string): IconName {
  switch (type) {
    case 'cafe':
      return 'cup';
    case 'bar':
      return 'bottle';
    case 'food_truck':
      return 'takeaway';
    case 'restaurant':
      return 'dish';
    default:
      return 'store';
  }
}

/** A billing tone as a badge tone (neutral stays neutral). */
export const badgeTone = (tone: BillingTone): Exclude<BadgeTone, 'outline'> => tone;

/**
 * The plan card's assistant line (assistant brief §7.3, BE-AI-05): "1,000
 * assistant messages a month", "Unlimited assistant messages", or nothing
 * when the plan has none. Messages, never money. Reads `assistantMessages`
 * (from `aiMessagesPerPeriod`) when the plan parser provides it.
 */
export function assistantAllowanceLine(plan: Plan): string | null {
  const limit = plan.assistantMessages;
  if (!limit || limit.kind === 'not-included') return null;
  if (limit.kind === 'unlimited') return 'Unlimited assistant messages';
  return `${limit.max.toLocaleString('en-IN')} assistant messages a month`;
}
