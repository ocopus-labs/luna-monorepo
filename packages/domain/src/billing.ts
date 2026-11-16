/**
 * Platform billing intervals and the e-mandate rule (platform-admin brief
 * D10, BE-PA-37, BE-PA-40).
 *
 * Launch is **monthly only**. Yearly stays hidden until each paid plan has a
 * yearly Dodo product and the e-mandate copy below ships with it: the API
 * keeps `priceYearly` for the admin plan editor but leaves it out of the
 * public plan list, and nothing offers a yearly checkout.
 */
export const YEARLY_BILLING_ENABLED = false;

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/** Intervals a business can buy today. */
export const BILLING_INTERVALS_ON_SALE: readonly BillingInterval[] = YEARLY_BILLING_ENABLED
  ? ['month', 'year']
  : ['month'];

/**
 * RBI e-mandate: a recurring card charge above ₹15,000 needs the
 * cardholder's approval (an OTP) on every renewal, so it can't auto-renew
 * silently (BE-PA-40). In paise, incl. GST — what the card is charged.
 */
export const E_MANDATE_LIMIT_PAISE = 1_500_000;

/** True when a renewal of this charge (paise, incl. GST) needs the cardholder to approve it. */
export function needsMandateApproval(chargePaise: number): boolean {
  return chargePaise > E_MANDATE_LIMIT_PAISE;
}

/**
 * Owner-facing copy for a renewal above the e-mandate limit (pa22 and the
 * T-3 renewal notice). Prepared for yearly plans; not shown while
 * `YEARLY_BILLING_ENABLED` is false.
 */
export const E_MANDATE_COPY = {
  title: 'Your bank will ask you to approve this renewal',
  body: 'Indian rules ask cardholders to approve automatic card payments above ₹15,000 each time. A few days before this plan renews we’ll email you a link; approve the payment with your bank’s one-time code and the plan carries on. If it isn’t approved, the renewal fails and we’ll remind you before anything changes.',
  noticeCta: 'Approve the renewal',
} as const;

/**
 * The published Enterprise anchor (franchise plan decision 3, pricing v3
 * §10; RX-52 / F11). Enterprise has no self-serve price: its plan row is
 * priced 0 (`contactSales`) and sales put an outlet on it. What the plan
 * cards, the Brand HQ wizard and the marketing site publish is this "from"
 * figure, so a chain gets a number before it emails.
 *
 * - `perOutletMonthly`: per outlet a month, before GST (a decimal string,
 *   the way plan prices travel).
 * - `yearlyMonths`: a year costs this many months (10 = two months free).
 * - `customFromOutlets`: from this many outlets the price is set with sales.
 *
 * Display only: nothing checks out against it.
 */
export const ENTERPRISE_ANCHOR = {
  currency: 'INR',
  perOutletMonthly: '2499.00',
  yearlyMonths: 10,
  customFromOutlets: 5,
} as const;

/**
 * Pricing v4 Free (`tmp-inv/pricing-v4/DECISIONS.md` #2): bills never run
 * out (the wall is devices, users and features), with a fair-use message,
 * not a block, from about 10,000 bills a month, and email receipts capped at
 * 300 a month (then print or share a link). The entitlement fallback reads
 * `maxOrdersPerMonth` from here; the plan row itself moves in PV4-2 (a new
 * Free plan version, D22), which also adds the email-receipt limit column
 * and the fair-use notice. Until then the seeded row keeps its 300 cap.
 */
export const FREE_PLAN_V4 = {
  /** -1 = unlimited bills. */
  maxOrdersPerMonth: -1,
  /** Above this, Free asks to move to a paid plan (a message, never a block). */
  fairUseOrdersPerMonth: 10_000,
  maxDevices: 1,
  maxTeamMembers: 2,
  /** Email receipts per business-local month (PV4-2 enforces it). */
  emailReceiptsPerPeriod: 300,
} as const;

export interface EnterpriseAnchor {
  readonly currency: string;
  /** Per outlet a month, before GST: "2499.00". */
  readonly monthly: string;
  /** Per outlet a year, before GST: "24990.00" (`yearlyMonths` × monthly). */
  readonly yearly: string;
  /** A year costs this many months. */
  readonly yearlyMonths: number;
  /** From this many outlets, pricing is custom. */
  readonly customFromOutlets: number;
}

/** The Enterprise anchor with its yearly figure worked out in whole paise. */
export function enterpriseAnchor(): EnterpriseAnchor {
  const [rupees = '0', fraction = ''] = ENTERPRISE_ANCHOR.perOutletMonthly.split('.');
  const monthlyPaise = BigInt(rupees) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  const yearlyPaise = monthlyPaise * BigInt(ENTERPRISE_ANCHOR.yearlyMonths);
  const yearlyFraction = (yearlyPaise % 100n).toString().padStart(2, '0');
  return {
    currency: ENTERPRISE_ANCHOR.currency,
    monthly: ENTERPRISE_ANCHOR.perOutletMonthly,
    yearly: `${yearlyPaise / 100n}.${yearlyFraction}`,
    yearlyMonths: ENTERPRISE_ANCHOR.yearlyMonths,
    customFromOutlets: ENTERPRISE_ANCHOR.customFromOutlets,
  };
}
