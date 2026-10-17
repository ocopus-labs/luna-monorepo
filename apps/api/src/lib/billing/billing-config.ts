/**
 * Platform billing configuration (platform-admin brief §3.3, §3.7, §17.4;
 * billing-razorpay brief §11, BE-RZP-22).
 *
 * | Env | Default | Meaning |
 * |---|---|---|
 * | `BILLING_GATEWAY` | `razorpay` | Gateway for **new** checkouts: `razorpay`, `dodo`, or `fake` (e2e; a network-free Razorpay stand-in, refused in production). Existing rows always use their own gateway (`row.source`). |
 * | `BILLING_ALLOW_FAKE` | `false` | Lets `BILLING_GATEWAY=fake` / `BILLING_DODO_FAKE=1` run under `NODE_ENV=production` (a preview or load-test box that otherwise runs like production). Without it production refuses the fakes and stops the boot. Ignored (fakes stay refused) when a live key is configured: `rzp_live_` billing key, or a Dodo key without `DODO_TEST_MODE=true`. In production the fake Razorpay webhook secret is never accepted; set `RZP_BILLING_WEBHOOK_SECRET`. |
 * | `RZP_BILLING_KEY_ID` / `RZP_BILLING_KEY_SECRET` | none | ocopus's own Razorpay account for platform billing. Never the tenants' `RAZORPAY_*`. Without them (and no explicit `BILLING_GATEWAY=razorpay`) nothing is on sale: plans say "Upgrades open soon". |
 * | `RZP_BILLING_WEBHOOK_SECRET` (+ `_PREVIOUS`) | none | HMAC secret(s) for `POST /webhook/rzp-billing`; the previous one is accepted during a rotation. |
 * | `RZP_BILLING_ALLOW_TEST_KEYS` | `false` | `rzp_test_` keys are used only with this set. `rzp_live_` keys are refused unless `NODE_ENV=production`. |
 * | `RZP_TOTAL_COUNT_MONTHLY` / `_YEARLY` | `120` / `10` | Subscription length in cycles (D21). |
 * | `RZP_CUSTOMER_NOTIFY` | `false` | We send receipts and invoices (D9). |
 * | `RZP_CHECKOUT_EXPIRE_MINUTES` | `30` | `expire_by` on a new checkout, and the pending-checkout hold. |
 * | `BILLING_ENV` | NODE_ENV | Written to Razorpay `notes.env` and checked on every event, so two deployments sharing an account never apply each other's events. |
 * | `RZP_TRIAL_START_MIN_HOURS` | `24` | A trial conversion starts at the trial end when at least this much trial is left (D5). |
 * | `RZP_CANCEL_LEAD_HOURS` / `RZP_SWITCH_FREEZE_HOURS` | `72` / `48` | Phase C (deferred cancel, switch freeze). |
 * | `DODO_PER_SUBSCRIPTION_TAX_ID` | `true` | Dodo rows only. Can `tax_id` / `customer_business_name` differ per subscription for one customer? |
 * | `DODO_MERCHANT_OF_RECORD` | `true` | Dodo rows only. `false` means we owe our own GST invoices for Dodo charges too. Razorpay rows always get ours. |
 * | `BILLING_PRICES_TAX_EXCLUSIVE` | `true` | Plans v2 prices exclude GST ("+ 18% GST"); the Razorpay plan amount is price x (1 + rate). |
 * | `BILLING_GST_RATE_PERCENT` | `18` | Snapshotted per invoice. |
 * | `BILLING_PAST_DUE_GRACE_DAYS` | `7` | App-side grace from the first failed renewal. |
 *
 * Plain function, no `@Injectable` (src/lib). Read per call so tests can set
 * the env; every value has a safe default. `rzpBillingBootProblems` is the
 * boot check: it never echoes a key, only its mode.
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
  /**
   * Gateway for new checkouts: `dodo` (default), `razorpay`, or `fake`
   * (e2e only, a Razorpay stand-in; refused in production).
   */
  gateway: 'dodo' | 'razorpay' | 'fake';
  /**
   * `BILLING_GATEWAY=fake`, or `BILLING_DODO_FAKE=1`, was asked for under
   * NODE_ENV=production without `BILLING_ALLOW_FAKE`.
   */
  fakeRefused: boolean;
  /**
   * Dodo rows (legacy subscriptions, the reconcile read) go to the
   * network-free fake instead of the real Dodo API: `BILLING_GATEWAY=fake`,
   * or `BILLING_DODO_FAKE=1` alongside `BILLING_GATEWAY=razorpay` to test real
   * Razorpay (test mode) without ever calling Dodo. Never in production.
   */
  dodoFake: boolean;
  /** New checkouts go through the Razorpay pipeline (real or fake). */
  razorpayCheckout: boolean;
  rzp: RzpBillingConfig;
}

export interface RzpBillingConfig {
  keyId: string | null;
  /** Never logged; only the API reads it. */
  keySecret: string | null;
  webhookSecret: string | null;
  webhookSecretPrevious: string | null;
  /** `test` (`rzp_test_`), `live` (`rzp_live_`), or null when unset/unknown. */
  mode: 'test' | 'live' | null;
  allowTestKeys: boolean;
  totalCountMonthly: number;
  totalCountYearly: number;
  customerNotify: boolean;
  checkoutExpireMinutes: number;
  trialStartMinHours: number;
  cancelLeadHours: number;
  switchFreezeHours: number;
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

function text(name: string): string | null {
  const raw = process.env[name];
  return raw && raw.trim() ? raw.trim() : null;
}

export function rzpBillingConfig(): RzpBillingConfig {
  const keyId = text('RZP_BILLING_KEY_ID');
  return {
    keyId,
    keySecret: text('RZP_BILLING_KEY_SECRET'),
    webhookSecret: text('RZP_BILLING_WEBHOOK_SECRET'),
    webhookSecretPrevious: text('RZP_BILLING_WEBHOOK_SECRET_PREVIOUS'),
    mode: keyId?.startsWith('rzp_live_')
      ? 'live'
      : keyId?.startsWith('rzp_test_')
        ? 'test'
        : null,
    allowTestKeys: bool('RZP_BILLING_ALLOW_TEST_KEYS', false),
    totalCountMonthly: int('RZP_TOTAL_COUNT_MONTHLY', 120, 1),
    totalCountYearly: int('RZP_TOTAL_COUNT_YEARLY', 10, 1),
    customerNotify: bool('RZP_CUSTOMER_NOTIFY', false),
    checkoutExpireMinutes: int('RZP_CHECKOUT_EXPIRE_MINUTES', 30, 16),
    trialStartMinHours: int('RZP_TRIAL_START_MIN_HOURS', 24, 1),
    cancelLeadHours: int('RZP_CANCEL_LEAD_HOURS', 72, 1),
    switchFreezeHours: int('RZP_SWITCH_FREEZE_HOURS', 48, 1),
  };
}

/**
 * Why the Razorpay billing client must not start (§10 "Keys and mode").
 * Empty = fine. Values are never echoed, only the mode.
 *
 * - `rzp_live_` keys outside `NODE_ENV=production` are refused, always: a
 *   dev or staging box must never charge a real card.
 * - `rzp_test_` keys need `RZP_BILLING_ALLOW_TEST_KEYS=true`, in production
 *   too (a staging box runs NODE_ENV=production).
 * - A key id that is neither is refused.
 * - `BILLING_GATEWAY=razorpay` needs the key id, secret and webhook secret.
 */
export function rzpBillingBootProblems(
  env: { production: boolean } = {
    production: process.env.NODE_ENV === 'production',
  },
): string[] {
  const cfg = rzpBillingConfig();
  const wantsRazorpay =
    (process.env.BILLING_GATEWAY ?? '').toLowerCase() === 'razorpay';
  const out: string[] = [];
  if (cfg.keyId) {
    if (cfg.mode === null) {
      out.push(
        'RZP_BILLING_KEY_ID is not a Razorpay key id (rzp_test_... or rzp_live_...)',
      );
    } else if (cfg.mode === 'live' && !env.production) {
      out.push(
        'RZP_BILLING_KEY_ID is a LIVE key and NODE_ENV is not production: live keys are refused outside production',
      );
    } else if (cfg.mode === 'test' && !cfg.allowTestKeys) {
      out.push(
        'RZP_BILLING_KEY_ID is a test key: set RZP_BILLING_ALLOW_TEST_KEYS=true to use Razorpay test mode',
      );
    }
    if (!cfg.keySecret) out.push('RZP_BILLING_KEY_SECRET is not set');
  }
  if (wantsRazorpay) {
    if (!cfg.keyId) {
      out.push('BILLING_GATEWAY=razorpay needs RZP_BILLING_KEY_ID');
    }
    if (!cfg.webhookSecret) {
      out.push('BILLING_GATEWAY=razorpay needs RZP_BILLING_WEBHOOK_SECRET');
    }
  }
  return out;
}

/** Keys are present and allowed: the real Razorpay billing client may run. */
export function rzpBillingUsable(): boolean {
  const cfg = rzpBillingConfig();
  return (
    !!cfg.keyId && !!cfg.keySecret && rzpBillingBootProblems().length === 0
  );
}

/**
 * A key that charges real cards is configured: a `rzp_live_` billing key, or
 * a Dodo API key without `DODO_TEST_MODE=true`. `BILLING_ALLOW_FAKE` is
 * refused next to either.
 */
export function liveBillingKeysConfigured(): boolean {
  const rzpKey = (process.env.RZP_BILLING_KEY_ID ?? '').trim();
  const dodoKey = (process.env.DODO_API_KEY ?? '').trim();
  const dodoTest = (process.env.DODO_TEST_MODE ?? '').trim() === 'true';
  return rzpKey.startsWith('rzp_live_') || (!!dodoKey && !dodoTest);
}

export function billingConfig(): BillingConfig {
  const asked = (process.env.BILLING_GATEWAY ?? '').toLowerCase();
  const wantsFake = asked === 'fake';
  const isProduction = process.env.NODE_ENV === 'production';
  // The fakes are refused in production unless explicitly allowed, so a
  // preview box can run NODE_ENV=production (prod log levels, no dev-only
  // paths) and still never reach a real gateway.
  // Never next to a gateway that moves real money: with a live Razorpay key
  // or a live-mode Dodo key configured, the flag is ignored and the fakes stay
  // refused (a fake Dodo next to live Razorpay would turn legacy cancels and
  // plan changes into no-ops while Dodo keeps charging).
  const fakeAllowed =
    !isProduction ||
    (bool('BILLING_ALLOW_FAKE', false) && !liveBillingKeysConfigured());
  const fake = wantsFake && fakeAllowed;
  const wantsDodoFake = bool('BILLING_DODO_FAKE', false);
  // Razorpay by default; `dodo` only when asked for (phase E keeps Dodo
  // rows on Dodo either way).
  const gateway: BillingConfig['gateway'] = fake
    ? 'fake'
    : asked === 'dodo'
      ? 'dodo'
      : 'razorpay';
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
    gateway,
    fakeRefused: (wantsFake || wantsDodoFake) && !fakeAllowed,
    dodoFake: (fake || wantsDodoFake) && fakeAllowed,
    razorpayCheckout: gateway === 'razorpay' || gateway === 'fake',
    rzp: rzpBillingConfig(),
  };
}

export const DAY_MS = 86_400_000;
