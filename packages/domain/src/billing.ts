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
