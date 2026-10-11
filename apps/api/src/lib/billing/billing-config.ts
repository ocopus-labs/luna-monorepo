/**
 * Platform billing configuration (platform-admin brief §3.3, §3.7, §17.4).
 *
 * The Dodo questions still open with the business are answered here, as
 * config, so a different answer changes an env var and not the code:
 *
 * | Env | Default | Open question |
 * |---|---|---|
 * | `DODO_PER_SUBSCRIPTION_TAX_ID` | `true` | Can `tax_id` / `customer_business_name` differ per subscription for one customer? If `false` the GSTIN goes on the checkout only and is not PATCHed onto a live subscription. |
 * | `DODO_MERCHANT_OF_RECORD` | `true` | Is Dodo merchant of record for domestic Indian sales? If `false` we owe our own GST invoices (a separate module, D11); the API reports `ownInvoicesRequired` and logs at boot. |
 * | `BILLING_PRICES_TAX_EXCLUSIVE` | `true` | Plans v2 prices exclude GST, so every price shows "+ 18% GST". Set `false` only for a gateway product priced GST-inclusive. |
 * | `BILLING_PAST_DUE_GRACE_DAYS` | `7` | Dodo's subscription grace period (D9), used when a `past_due` event carries no `past_due_ends_at`. |
 *
 * Plain function, no `@Injectable` (src/lib). Read per call so tests can set
 * the env; every value has a safe default.
 */
export interface BillingConfig {
  perSubscriptionTaxId: boolean;
  merchantOfRecord: boolean;
  pricesTaxExclusive: boolean;
  gstRatePercent: number;
  pastDueGraceDays: number;
  trialDays: number;
  trialPlanSlug: string;
  /** Read-only window for extras after a downgrade/on-hold/trial end. */
  featureGraceDays: number;
  /** Max app-side trial length after an admin extension (§4 step 15). */
  maxTrialDays: number;
  noticeDailyCap: number;
  noticePerMinute: number;
  /** `dodo` (default) or `fake` (e2e only; refused in production). */
  gateway: 'dodo' | 'fake';
  /** `BILLING_GATEWAY=fake` was asked for under NODE_ENV=production. */
  fakeRefused: boolean;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw.toLowerCase() === 'true' || raw === '1';
}

function int(name: string, fallback: number, min = 0): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

export function billingConfig(): BillingConfig {
  const wantsFake =
    (process.env.BILLING_GATEWAY ?? '').toLowerCase() === 'fake';
  return {
    perSubscriptionTaxId: bool('DODO_PER_SUBSCRIPTION_TAX_ID', true),
    merchantOfRecord: bool('DODO_MERCHANT_OF_RECORD', true),
    pricesTaxExclusive: bool('BILLING_PRICES_TAX_EXCLUSIVE', true),
    gstRatePercent: int('BILLING_GST_RATE_PERCENT', 18),
    pastDueGraceDays: int('BILLING_PAST_DUE_GRACE_DAYS', 7, 1),
    trialDays: int('BILLING_TRIAL_DAYS', 14, 1),
    trialPlanSlug: process.env.BILLING_TRIAL_PLAN_SLUG || 'pro',
    featureGraceDays: int('BILLING_FEATURE_GRACE_DAYS', 7, 0),
    maxTrialDays: 30,
    noticeDailyCap: int('BILLING_NOTICE_DAILY_CAP', 2000, 1),
    noticePerMinute: int('BILLING_NOTICE_PER_MINUTE', 60, 1),
    gateway:
      wantsFake && process.env.NODE_ENV !== 'production' ? 'fake' : 'dodo',
    fakeRefused: wantsFake && process.env.NODE_ENV === 'production',
  };
}

export const DAY_MS = 86_400_000;
