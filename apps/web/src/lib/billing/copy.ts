import {
  formatDate,
  formatMoney,
  fromMinorUnits,
  isFreePlan,
  yearlyPerMonth,
  type BillingInterval,
  type BillingTone,
  type Plan,
  type UsageMetric,
} from '@ocopus/client-core';
import { enterpriseAnchor } from '@ocopus/domain/browser';
import type { BadgeTone, IconName } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

interface MetricCopy {
  readonly label: string;
  readonly hint: string;
  /** The limit on a plan card: "2 team members", "Unlimited bills". */
  readonly limit: (max: number | null) => string;
  /** Why a plan doesn't fit this business's usage (BIL-FR-17). */
  readonly exceeded: (used: number, max: number | null) => string;
}

/** A count with en-IN grouping ("1,840"). */
export const count = (n: number) => new Intl.NumberFormat('en-IN').format(n);

/**
 * How each metered limit is named on the billing screens (PRD 18 BIL-FR-13/17,
 * per business since platform-admin §3.8: there is no outlets meter). The
 * words are getters and functions, so they follow the UI language when read.
 * Counts go in already formatted (`count`); the plural picks on the raw number.
 */
export const METRIC_COPY: Readonly<Record<UsageMetric, MetricCopy>> = {
  teamMembers: {
    get label() {
      return m.billing_metric_team();
    },
    get hint() {
      return m.billing_metric_team_hint();
    },
    limit: (max) =>
      max === null
        ? m.billing_metric_team_unlimited()
        : m.billing_metric_team_limit({ count: max, n: count(max) }),
    exceeded: (used, max) =>
      max
        ? m.billing_metric_team_exceeded({ count: used, n: count(used), max: count(max) })
        : m.billing_metric_team_exceeded_none({ count: used, n: count(used) }),
  },
  ordersPerMonth: {
    get label() {
      return m.billing_metric_bills();
    },
    get hint() {
      return m.billing_metric_bills_hint();
    },
    limit: (max) =>
      max === null
        ? m.billing_metric_bills_unlimited()
        : m.billing_metric_bills_limit({ count: max, n: count(max) }),
    exceeded: (used, max) =>
      max
        ? m.billing_metric_bills_exceeded({ count: used, n: count(used), max: count(max) })
        : m.billing_metric_bills_exceeded_none({ count: used, n: count(used) }),
  },
};

/** `formatMoney` over integer paise, never arithmetic in the app. */
export function paise(amount: number, currency = 'INR'): string {
  return formatMoney(fromMinorUnits(BigInt(Math.round(amount)), currency), currency);
}

/** A list price: "₹299", "₹2,990", "₹249.50" (a zero fraction is dropped). */
export const listPrice = (amount: string, currency: string) =>
  formatMoney(amount, currency, { trimZeroFraction: true });

/** A plan's monthly price as the API sent it ("₹1,199"), "Free", or "Custom". */
export function planPrice(
  plan: Pick<Plan, 'slug' | 'priceMonthly' | 'currency'> &
    Partial<Pick<Plan, 'tier' | 'contactSales'>>,
): string {
  if (plan.contactSales) return m.billing_price_custom();
  return isFreePlan(plan) ? m.billing_price_free() : listPrice(plan.priceMonthly, plan.currency);
}

/** How a plan card shows its price for the chosen interval. */
export interface PriceView {
  /** The big figure: "₹249", "Free", "Custom". */
  readonly amount: string;
  /** Beside it, for a per-month figure. */
  readonly perMonth: boolean;
  /** The quiet line under it: "billed yearly, ₹2,990 a year". */
  readonly detail: string;
  /** "+ 18% GST" on a paid price, when prices are tax-exclusive. */
  readonly gst: string | null;
}

/**
 * The price on a plan card (display only: no interval here starts a
 * checkout). Yearly shows the published yearly price as whole rupees a month
 * ("₹249/mo billed yearly", 2,990 / 12 rounded down) and the yearly total; a
 * plan without a yearly list price shows its monthly price either way.
 */
export function priceView(
  plan: Plan,
  interval: BillingInterval,
  catalog: { pricesTaxExclusive: boolean; gstRatePercent: number } | null,
): PriceView {
  if (plan.contactSales && plan.fromPrice) {
    // The published Enterprise anchor (RX-52): "From ₹2,499 /mo per outlet",
    // its yearly figure (10×), always before GST. Display only.
    const from = plan.fromPrice;
    return {
      amount: m.billing_price_from({ amount: listPrice(from.monthly, from.currency) }),
      perMonth: true,
      detail: m.billing_enterprise_yearly({
        amount: listPrice(from.yearly, from.currency),
        months: from.yearlyMonths,
      }),
      gst: gstSuffix(catalog) ?? m.billing_plus_gst(),
    };
  }
  if (plan.contactSales) {
    return {
      amount: m.billing_price_custom(),
      perMonth: false,
      detail: m.billing_price_custom_detail(),
      gst: null,
    };
  }
  if (isFreePlan(plan)) {
    return {
      amount: m.billing_price_free(),
      perMonth: false,
      detail: m.billing_price_free_detail(),
      gst: null,
    };
  }
  const gst = gstSuffix(catalog);
  const perMonth = interval === 'yearly' ? yearlyPerMonth(plan.listPriceYearly) : null;
  if (perMonth && plan.listPriceYearly) {
    return {
      amount: listPrice(perMonth, plan.currency),
      perMonth: true,
      detail: m.billing_price_billed_yearly({
        amount: listPrice(plan.listPriceYearly, plan.currency),
      }),
      gst,
    };
  }
  return {
    amount: listPrice(plan.priceMonthly, plan.currency),
    perMonth: true,
    detail: m.billing_price_billed_monthly(),
    gst,
  };
}

/** "+ 18% GST", only when the products are tax-exclusive (platform-admin §3.7). */
export function gstSuffix(catalog: { pricesTaxExclusive: boolean; gstRatePercent: number } | null) {
  return catalog?.pricesTaxExclusive
    ? m.billing_gst_suffix({ rate: catalog.gstRatePercent })
    : null;
}

/**
 * The published Enterprise anchor as message arguments (RX-52): "₹2,499"
 * a month, "₹24,990" a year, "10" months, from "5" outlets. Before GST.
 */
export function enterpriseAnchorArgs() {
  const a = enterpriseAnchor();
  return {
    monthly: listPrice(a.monthly, a.currency),
    yearly: listPrice(a.yearly, a.currency),
    months: a.yearlyMonths,
    count: a.customFromOutlets,
  };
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
  if (limit.kind === 'unlimited') return m.billing_assistant_unlimited();
  return m.billing_assistant_limit({ max: limit.max.toLocaleString('en-IN') });
}
