import { unwrap, type Schema } from '@ocopus/contract';
import { GSTIN_PATTERN, INDIAN_STATES } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { m } from '@ocopus/i18n/messages';
import { formatDate, uiDateLocale } from '../format/date';
import { parseBusinessUsage, type BusinessUsageView, type Plan } from '../account/model';
import { isFreePlan } from '../account/billing';
import { queryKeys } from '../query/keys';
import { STORAGE_KEYS, type StorageKeyDef } from '../storage/registry';

/**
 * Per-business billing (platform-admin brief §3, §12.1): the plan belongs to
 * the business. API calls for `/business/:id/billing/*` and the account list,
 * plus the rules the screens render (status pill, plan action, banner,
 * result outcome) as pure functions so they are unit-tested.
 *
 * Money stays integer paise from the server (`*Paise`); format it with
 * `formatMoney(fromMinorUnits(…))`. Never sum it here.
 */

export type BusinessBilling = Schema<'BusinessBillingStateDto'>;
export type BusinessBillingUsage = Schema<'BusinessUsageResponseDto'>;
export type BusinessUsageItem = Schema<'BusinessUsageItemDto'>;
export type BillingInvoice = Schema<'BillingInvoiceDto'>;
export type BillingInvoicePage = Schema<'BillingInvoicesResponseDto'>;
export type BillingDetails = Schema<'BillingDetailsDto'>;
export type BillingDetailsInput = Schema<'UpdateBillingDetailsDto'>;
export type ChangePlanOutcome = Schema<'ChangePlanResultDto'>;
export type AccountBilling = Schema<'AccountBillingResponseDto'>;
export type AccountBillingRow = Schema<'AccountBillingRowDto'>;
export type AccountTrial = Schema<'AccountTrialDto'>;
export type BillingPlanRef = Schema<'BillingPlanRefDto'>;
export type PlatformInvoiceSummary = Schema<'PlatformInvoiceSummaryDto'>;
export type RazorpayCheckoutSession = Schema<'RazorpayCheckoutSessionDto'>;
export type CheckoutConfirmOutcome = Schema<'CheckoutConfirmResponseDto'>;
export type CheckoutInterval = NonNullable<Schema<'BusinessCheckoutDto'>['interval']>;

const biz = (businessId: string) => ({ params: { path: { businessId } } });

// ── API ────────────────────────────────────────────────────────────────

export async function fetchBusinessBilling(
  client: PolicyClient,
  businessId: string,
): Promise<BusinessBilling> {
  return (
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/billing/subscription', biz(businessId)),
    )
  ).subscription;
}

/** This business's meters (team, orders this month), limits read once (Q39). */
export async function fetchBusinessUsage(
  client: PolicyClient,
  businessId: string,
): Promise<BusinessUsageView> {
  return parseBusinessUsage(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/billing/usage', biz(businessId))),
  );
}

export async function fetchBusinessInvoices(
  client: PolicyClient,
  businessId: string,
  cursor?: string | null,
): Promise<BillingInvoicePage> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/billing/invoices', {
      params: { path: { businessId }, query: cursor ? { cursor } : {} },
    }),
  );
}

/**
 * Our GST invoice or credit note as a PDF (BE-INV-08). Owners and the
 * accountant; another business's id is a 404.
 */
export async function downloadPlatformInvoicePdf(
  client: PolicyClient,
  businessId: string,
  invoiceId: string,
): Promise<Blob> {
  const result = await client.api.GET(
    '/api/v1/business/{businessId}/billing/invoices/{invoiceId}/pdf',
    { params: { path: { businessId, invoiceId } }, parseAs: 'blob' },
  );
  return (await unwrap(result as never)) as Blob;
}

/** `OC/26-27/000123` → `OC-26-27-000123.pdf` (as the API names it). */
export function invoiceFilename(number: string): string {
  return `${number.replace(/\//g, '-')}.pdf`;
}

/**
 * How an owner's invoice row presents its GST document: ours (a PDF), Dodo's
 * (a link, merchant of record) or ours still being prepared.
 */
export type InvoiceDocumentView =
  | { kind: 'ocopus'; document: PlatformInvoiceSummary }
  | { kind: 'dodo'; url: string }
  | { kind: 'pending' }
  | { kind: 'none' };

export function invoiceDocumentView(inv: BillingInvoice): InvoiceDocumentView {
  if (inv.document) return { kind: 'ocopus', document: inv.document };
  if (inv.issuer === 'dodo' && inv.invoiceUrl) return { kind: 'dodo', url: inv.invoiceUrl };
  if (inv.issuer === 'ocopus' && inv.status === 'succeeded' && inv.amountPaise > 0) {
    return { kind: 'pending' };
  }
  return { kind: 'none' };
}

// ── Billing details form (BE-INV-12, WEB-RZP-05) ───────────────────────

export interface BillingDetailsFormValues {
  legalName: string;
  gstin: string;
  stateCode: string;
  addressLine1: string;
  city: string;
  pincode: string;
}

export type BillingDetailsField = keyof BillingDetailsFormValues;

/** "Your GSTIN is registered in Karnataka; choose Karnataka." (as the API says it). */
export function gstinStateMismatch(gstinStateCode: string): string {
  const name =
    INDIAN_STATES.find((s) => s.gstCode === gstinStateCode)?.name ??
    m.billing_cc_form_state_code({ code: gstinStateCode });
  return m.billing_cc_form_state_mismatch({ state: name });
}

/**
 * The same rules the API applies, so most errors show before a round trip:
 * the state is required; a GSTIN is optional (B2C), and with one the state
 * must be the GSTIN's and the address line and city are required. The API
 * still checks the GSTIN checksum.
 */
export function validateBillingDetailsForm(
  f: BillingDetailsFormValues,
): Partial<Record<BillingDetailsField, string>> {
  const e: Partial<Record<BillingDetailsField, string>> = {};
  const name = f.legalName.trim();
  if (name && name.length < 2) e.legalName = m.billing_cc_form_legal_name();
  const gstin = f.gstin.replace(/\s+/g, '').toUpperCase();
  if (gstin && !GSTIN_PATTERN.test(gstin)) {
    e.gstin = m.billing_cc_form_gstin();
  }
  if (!f.stateCode) {
    e.stateCode = m.billing_cc_form_state();
  } else if (gstin && !e.gstin && gstin.slice(0, 2) !== f.stateCode) {
    e.stateCode = gstinStateMismatch(gstin.slice(0, 2));
  }
  if (gstin && !f.addressLine1.trim()) {
    e.addressLine1 = m.billing_cc_form_address();
  }
  if (gstin && !f.city.trim()) e.city = m.billing_cc_form_city();
  if (f.pincode.trim() && !/^[1-9]\d{5}$/.test(f.pincode.trim())) {
    e.pincode = m.billing_cc_form_pincode();
  }
  return e;
}

/** The PUT body from the form: trimmed, blanks as null, GSTIN upper-case. */
export function billingDetailsBody(f: BillingDetailsFormValues): BillingDetailsInput {
  const blank = (v: string) => v.trim() || null;
  return {
    legalName: blank(f.legalName),
    gstin: f.gstin.replace(/\s+/g, '').toUpperCase() || null,
    stateCode: f.stateCode,
    addressLine1: blank(f.addressLine1),
    city: blank(f.city),
    pincode: blank(f.pincode),
  };
}

export async function fetchBillingDetails(
  client: PolicyClient,
  businessId: string,
): Promise<BillingDetails> {
  return (
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/billing/billing-details', biz(businessId)),
    )
  ).details;
}

export async function saveBillingDetails(
  client: PolicyClient,
  businessId: string,
  body: BillingDetailsInput,
): Promise<BillingDetails> {
  return (
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/billing/billing-details', {
        ...biz(businessId),
        body,
      }),
    )
  ).details;
}

/**
 * What a checkout opens: Dodo's hosted page (send the browser there), or a
 * Razorpay AutoPay session for Checkout.js (`fake` = the e2e stand-in, whose
 * session carries a pre-signed approval). Every amount is the server's.
 */
export type BusinessCheckout =
  | { readonly gateway: 'dodo'; readonly url: string }
  | {
      readonly gateway: AutopayGateway;
      readonly session: RazorpayCheckoutSession;
    };

/** The gateways that open Checkout.js (Razorpay, or its e2e fake). */
export type AutopayGateway = Exclude<Schema<'BusinessCheckoutResponseDto'>['gateway'], 'dodo'>;

/** Checkout for this business; the server picks the gateway and amounts (pa23, BE-RZP-05). */
export async function startBusinessCheckout(
  client: PolicyClient,
  businessId: string,
  planSlug: string,
  interval: CheckoutInterval = 'month',
): Promise<BusinessCheckout> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/billing/checkout', {
      ...biz(businessId),
      body: { planSlug, interval },
    }),
  );
  if (res.gateway === 'dodo') {
    if (!res.checkoutUrl) throw new Error('Checkout returned no URL');
    return { gateway: 'dodo', url: res.checkoutUrl };
  }
  if (!res.razorpay) throw new Error('Checkout returned no session');
  return { gateway: res.gateway, session: res.razorpay };
}

/** The Checkout.js handler response, as Razorpay hands it over. */
export interface RazorpaySubscriptionResponse {
  readonly razorpay_payment_id: string;
  readonly razorpay_subscription_id: string;
  readonly razorpay_signature: string;
}

/**
 * Tell the server the owner approved (BE-RZP-06). It verifies the signature
 * and shows "confirming"; the plan itself changes only when Razorpay
 * confirms, so the result page polls the business's plan.
 */
export async function confirmBusinessCheckout(
  client: PolicyClient,
  businessId: string,
  response: RazorpaySubscriptionResponse,
): Promise<CheckoutConfirmOutcome> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/billing/checkout/confirm', {
      ...biz(businessId),
      body: {
        razorpayPaymentId: response.razorpay_payment_id,
        razorpaySubscriptionId: response.razorpay_subscription_id,
        razorpaySignature: response.razorpay_signature,
      },
    }),
  );
}

/** Integer paise to "₹824.82" (whole rupees drop the paise: "₹699"). */
export function rupees(paise: number): string {
  const whole = paise % 100 === 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(paise / 100);
}

export interface MandateCopy {
  /** "₹824.82 a month" */
  readonly recurring: string;
  /** "₹699 + 18% GST" */
  readonly breakdown: string;
  /** "First debit today" / "First debit on 30 October" */
  readonly firstDebit: string;
  /** The sentence shown before Checkout.js opens (WEB-RZP-02). */
  readonly approval: string;
}

/**
 * What the owner approves, said before Razorpay opens (RBI e-mandate rules,
 * brief §1.3): the recurring amount incl. GST, the frequency and the first
 * debit date. Pure; the amounts are the session's (server-chosen).
 */
export function mandateCopy(
  s: Pick<
    RazorpayCheckoutSession,
    'amountPaise' | 'pricePaise' | 'taxPaise' | 'interval' | 'firstChargeAt'
  >,
  gstRatePercent: number,
  timeZone = 'Asia/Kolkata',
): MandateCopy {
  const amount = rupees(s.amountPaise);
  const recurring =
    s.interval === 'year' ? m.billing_cc_per_year({ amount }) : m.billing_cc_per_month({ amount });
  const price = rupees(s.pricePaise);
  const breakdown =
    s.taxPaise > 0
      ? m.billing_cc_breakdown_gst({ price, rate: String(gstRatePercent) })
      : m.billing_cc_breakdown_gst_included({ price });
  const first = s.firstChargeAt
    ? new Intl.DateTimeFormat(uiDateLocale(), { day: 'numeric', month: 'long', timeZone }).format(
        new Date(s.firstChargeAt),
      )
    : null;
  const firstDebit = first
    ? m.billing_cc_first_debit_on({ date: first })
    : m.billing_cc_first_debit_today();
  const approval = first
    ? m.billing_cc_approval_later({ recurring, breakdown, date: first })
    : m.billing_cc_approval_today({ recurring, breakdown });
  return { recurring, breakdown, firstDebit, approval };
}

export async function changeBusinessPlan(
  client: PolicyClient,
  businessId: string,
  planSlug: string,
): Promise<ChangePlanOutcome> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/billing/change-plan', {
      ...biz(businessId),
      body: { planSlug },
    }),
  );
}

/** "Keep <plan>": drop the scheduled downgrade. */
export async function keepCurrentPlan(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(
    client.api.DELETE(
      '/api/v1/business/{businessId}/billing/change-plan/scheduled',
      biz(businessId),
    ),
  );
}

export async function cancelBusinessPlan(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/billing/cancel', biz(businessId)));
}

export async function resumeBusinessPlan(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/billing/resume', biz(businessId)));
}

export async function openBusinessPortal(
  client: PolicyClient,
  businessId: string,
): Promise<string> {
  const { url } = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/billing/portal', biz(businessId)),
  );
  if (!url) throw new Error('The billing portal returned no link');
  return url;
}

/** pa21: every owned business with its plan, the trial line, the migration notice. */
export async function fetchAccountBilling(client: PolicyClient): Promise<AccountBilling> {
  return unwrap(client.api.GET('/api/v1/subscription/businesses'));
}

export async function moveMigratedPlan(
  client: PolicyClient,
  toBusinessId: string,
): Promise<string> {
  return (
    await unwrap(client.api.POST('/api/v1/subscription/move-plan', { body: { toBusinessId } }))
  ).primaryBusinessId;
}

// ── Rules ──────────────────────────────────────────────────────────────

export type BillingTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral';

type StatusInput = Pick<
  BusinessBilling,
  | 'status'
  | 'entitled'
  | 'source'
  | 'cancelAtPeriodEnd'
  | 'currentPeriodEnd'
  | 'trialEndsAt'
  | 'compUntil'
> &
  Partial<Pick<BusinessBilling, 'grantedTier'>>;

/**
 * The plan comes from a `tier:` grant (a brand's outlet coverage, a
 * grandfather or comp grant), not from a subscription: `plan` is the granted
 * plan while `billedPlan` stays the business's own (Free). UI-0: the page
 * must say so instead of "Free" beside the granted plan's name.
 */
export function isGrantedPlan(
  b: Pick<BusinessBilling, 'entitled'> & Partial<Pick<BusinessBilling, 'grantedTier'>>,
): boolean {
  return !!b.grantedTier && b.entitled !== 'paid' && b.entitled !== 'trial';
}

const DAY = 86_400_000;

/** Whole days left until `iso` (never negative). */
export function daysLeft(iso: string | null | undefined, now: Date = new Date()): number {
  if (!iso) return 0;
  return Math.max(0, Math.ceil((Date.parse(iso) - now.getTime()) / DAY));
}

/**
 * The status pill (pa21 row, pa22 summary). Every state has a word beside
 * its colour: "Trial · 9 days left", "Active", "Payment failed", "On hold",
 * "Cancels 12 Nov", "Free until 23 Nov", "Free".
 */
export function billingStatusView(
  s: StatusInput,
  now: Date = new Date(),
): { label: string; tone: BillingTone } {
  const short = (iso: string) => formatDate(iso);
  if (s.status === 'past_due') {
    return { label: m.billing_cc_status_payment_failed(), tone: 'destructive' };
  }
  if (s.status === 'on_hold') return { label: m.billing_cc_status_on_hold(), tone: 'destructive' };
  if (s.entitled === 'trial' && s.trialEndsAt) {
    const d = daysLeft(s.trialEndsAt, now);
    return { label: m.billing_cc_status_trial_days_left({ count: d }), tone: 'info' };
  }
  if (s.entitled === 'comp' && s.compUntil) {
    return { label: m.billing_cc_status_free_until({ date: short(s.compUntil) }), tone: 'info' };
  }
  if (s.entitled === 'paid' && s.cancelAtPeriodEnd && s.currentPeriodEnd) {
    return {
      label: m.billing_cc_status_cancels({ date: short(s.currentPeriodEnd) }),
      tone: 'warning',
    };
  }
  if (s.status === 'canceled' && s.entitled === 'paid' && s.currentPeriodEnd) {
    return {
      label: m.billing_cc_status_ends({ date: short(s.currentPeriodEnd) }),
      tone: 'warning',
    };
  }
  if (s.entitled === 'paid') return { label: m.billing_cc_status_active(), tone: 'success' };
  if (isGrantedPlan(s)) return { label: m.billing_cc_status_granted(), tone: 'info' };
  return { label: m.billing_cc_status_free(), tone: 'neutral' };
}

export type BusinessPlanAction =
  | { readonly kind: 'current' }
  /** No paid plan: a checkout for this business. */
  | { readonly kind: 'checkout' }
  /** A higher price: prorated now. */
  | { readonly kind: 'upgrade' }
  /** A lower price: from the next billing date. */
  | { readonly kind: 'downgrade' }
  /** This plan is the scheduled downgrade. */
  | { readonly kind: 'scheduled'; readonly effectiveAt: string | null }
  /** Free = cancel at the period end. */
  | { readonly kind: 'cancel' }
  /** No self-serve price (Enterprise, `contactSales`): "Talk to us". */
  | { readonly kind: 'contact' }
  /**
   * A paid plan with no payment product yet (plans v2, before the new
   * payment provider): an honest "Upgrades open soon", never a checkout.
   */
  | { readonly kind: 'soon' }
  | { readonly kind: 'blocked'; readonly reason: string };

/** On a plan through a comp or a grant, with no subscription paying for it. */
function heldFree(
  b: Pick<BusinessBilling, 'entitled'> & Partial<Pick<BusinessBilling, 'grantedTier'>>,
): boolean {
  return b.entitled === 'comp' || isGrantedPlan(b);
}

/** A plan this page can check out: priced self-serve and on sale. */
function selfServe(target: Pick<Plan, 'contactSales' | 'purchasable'>): boolean {
  return !target.contactSales && target.purchasable !== false;
}

/**
 * What choosing `target` means for this business (§4). Checkout only from
 * Free, trial or comp; a paid business changes in place; past due and a
 * scheduled cancel block changes; managers never get an action. A plan with
 * no self-serve price is "contact"; a paid plan nobody can buy yet (no
 * payment product) is "soon", so nothing attempts a checkout that would fail.
 */
export function businessPlanAction(
  b: Pick<
    BusinessBilling,
    | 'plan'
    | 'billedPlan'
    | 'status'
    | 'entitled'
    | 'hasPaidSubscription'
    | 'cancelAtPeriodEnd'
    | 'pendingPlan'
    | 'pendingPlanEffectiveAt'
    | 'canManage'
  > &
    Partial<Pick<BusinessBilling, 'gateway' | 'razorpay' | 'grantedTier'>>,
  target: Plan,
  /** The plan list, for the billed plan's price (upgrade vs downgrade). */
  plans: readonly Plan[],
): BusinessPlanAction {
  const current = b.hasPaidSubscription ? b.billedPlan : b.plan;
  const paid = b.hasPaidSubscription && b.entitled !== 'free';
  if (target.slug === current.slug && (paid || isFreePlan(target))) return { kind: 'current' };
  // CQ-28: a plan held free (comp or grant) that can't be bought here
  // (Enterprise, `contactSales`) is this business's plan, not "Talk to us".
  if (!paid && target.slug === b.plan.slug && heldFree(b) && !selfServe(target)) {
    return { kind: 'current' };
  }
  if (!b.canManage) return { kind: 'blocked', reason: m.billing_cc_blocked_owner_only() };
  // AutoPay already approved for a later start (trial conversion, D5).
  if (b.razorpay?.checkout?.state === 'authorized') {
    return {
      kind: 'blocked',
      reason:
        b.razorpay.checkout.planSlug === target.slug
          ? m.billing_cc_blocked_autopay_this_plan()
          : m.billing_cc_blocked_autopay_business(),
    };
  }
  // Changing or cancelling an AutoPay (Razorpay) plan opens in phase C.
  if (paid && b.gateway === 'razorpay') {
    return {
      kind: 'blocked',
      reason: m.billing_cc_blocked_autopay_change(),
    };
  }
  if (b.status === 'past_due' || b.status === 'on_hold') {
    return { kind: 'blocked', reason: m.billing_cc_blocked_past_due() };
  }
  if (b.pendingPlan && b.pendingPlan.slug === target.slug) {
    return { kind: 'scheduled', effectiveAt: b.pendingPlanEffectiveAt };
  }
  if (isFreePlan(target)) {
    if (!paid) return { kind: 'current' };
    return b.cancelAtPeriodEnd ? { kind: 'scheduled', effectiveAt: null } : { kind: 'cancel' };
  }
  if (target.contactSales) return { kind: 'contact' };
  if (target.purchasable === false) return { kind: 'soon' };
  if (!paid) return { kind: 'checkout' };
  if (b.cancelAtPeriodEnd) {
    return { kind: 'blocked', reason: m.billing_cc_blocked_keep_first() };
  }
  const billed = plans.find((p) => p.slug === b.billedPlan.slug);
  // Unknown current price (a retired plan): treat a change as an upgrade, so
  // it is applied by Dodo now rather than silently scheduled.
  if (!billed) return { kind: 'upgrade' };
  return Number(target.priceMonthly) > Number(billed.priceMonthly)
    ? { kind: 'upgrade' }
    : { kind: 'downgrade' };
}

export type BillingBannerKind =
  | 'trial-ending'
  | 'past-due'
  | 'on-hold'
  | 'cancel-scheduled'
  | 'comp-ending'
  | 'grace'
  /** Pricing v3 P3: a grandfather / comp grant started or ends soon (owners). */
  | 'grant-ending';

export interface BillingBanner {
  readonly kind: BillingBannerKind;
  readonly tone: 'warning' | 'destructive' | 'info';
  readonly title: string;
  readonly body: string;
  /** The billing page action ("Choose a plan", "Update payment method"). */
  readonly action: string;
}

type BannerInput = Pick<
  Schema<'BusinessPlanSummaryDto'>,
  | 'status'
  | 'entitled'
  | 'cancelAtPeriodEnd'
  | 'currentPeriodEnd'
  | 'trialEndsAt'
  | 'compUntil'
  | 'pastDueEndsAt'
  | 'graceExpiresAt'
  | 'planName'
>;

/**
 * pa24: the one banner for a business, worst first: on hold, past due,
 * grace read-only, trial ending (≤ 3 days), comp ending (≤ 14 days), cancel
 * scheduled. Null when nothing needs saying.
 */
export function billingBanner(s: BannerInput, now: Date = new Date()): BillingBanner | null {
  const date = (iso: string) => formatDate(iso);
  if (s.status === 'on_hold') {
    return {
      kind: 'on-hold',
      tone: 'destructive',
      title: m.billing_cc_banner_on_hold_title(),
      body: m.billing_cc_banner_on_hold_body(),
      action: m.billing_cc_banner_choose_plan(),
    };
  }
  if (s.status === 'past_due') {
    return {
      kind: 'past-due',
      tone: 'destructive',
      title: m.billing_cc_status_payment_failed(),
      body: s.pastDueEndsAt
        ? m.billing_cc_banner_past_due_body_until({ date: date(s.pastDueEndsAt), plan: s.planName })
        : m.billing_cc_banner_past_due_body({ plan: s.planName }),
      action: m.billing_cc_banner_update_payment(),
    };
  }
  if (s.graceExpiresAt && Date.parse(s.graceExpiresAt) > now.getTime()) {
    return {
      kind: 'grace',
      tone: 'warning',
      title: m.billing_cc_banner_grace_title(),
      body: m.billing_cc_banner_grace_body({ date: date(s.graceExpiresAt) }),
      action: m.billing_cc_banner_choose_plan(),
    };
  }
  if (s.entitled === 'trial' && s.trialEndsAt && daysLeft(s.trialEndsAt, now) <= 3) {
    const d = daysLeft(s.trialEndsAt, now);
    return {
      kind: 'trial-ending',
      tone: 'info',
      title:
        d <= 0 ? m.billing_cc_banner_trial_today() : m.billing_cc_banner_trial_in({ count: d }),
      body: m.billing_cc_banner_trial_body({ date: date(s.trialEndsAt) }),
      action: m.billing_cc_banner_keep_plan_named({ plan: s.planName }),
    };
  }
  if (s.entitled === 'comp' && s.compUntil && daysLeft(s.compUntil, now) <= 14) {
    return {
      kind: 'comp-ending',
      tone: 'info',
      title: m.billing_cc_banner_comp_title({ plan: s.planName, date: date(s.compUntil) }),
      body: m.billing_cc_banner_comp_body(),
      action: m.billing_cc_banner_keep_plan_named({ plan: s.planName }),
    };
  }
  if (s.cancelAtPeriodEnd && s.currentPeriodEnd && s.entitled === 'paid') {
    return {
      kind: 'cancel-scheduled',
      tone: 'warning',
      title: m.billing_cc_banner_cancel_title({ plan: s.planName, date: date(s.currentPeriodEnd) }),
      body: m.billing_cc_banner_cancel_body(),
      action: m.billing_cc_banner_keep_the_plan(),
    };
  }
  return null;
}

/** Banners rank worst first; the account rail card shows the worst one. */
const BANNER_RANK: Record<BillingBannerKind, number> = {
  'on-hold': 0,
  'past-due': 1,
  grace: 2,
  'trial-ending': 3,
  'comp-ending': 4,
  'cancel-scheduled': 5,
  'grant-ending': 6,
};

export function worstBanner(banners: ReadonlyArray<BillingBanner | null>): BillingBanner | null {
  return (
    banners
      .filter((b): b is BillingBanner => !!b)
      .sort((a, b) => BANNER_RANK[a.kind] - BANNER_RANK[b.kind])[0] ?? null
  );
}

export type BusinessResultOutcome =
  | { readonly kind: 'confirmed'; readonly planName: string }
  /** AutoPay approved; the plan starts (first debit) at `firstChargeAt`. */
  | {
      readonly kind: 'scheduled';
      readonly planSlug: string;
      readonly firstChargeAt: string | null;
    }
  | { readonly kind: 'payment-failed' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'timeout' };

const FAILED = new Set(['failed', 'failure', 'declined', 'expired']);
const CANCELLED = new Set(['cancelled', 'canceled', 'abandoned']);

/**
 * pa23: success only when **this business's** `GET subscription` shows a
 * paid row on the target plan; a failed or abandoned checkout short-circuits;
 * running out of time is "still processing", never "cancelled".
 */
export function businessResultOutcome(input: {
  billing:
    | (Pick<BusinessBilling, 'hasPaidSubscription' | 'billedPlan' | 'status'> &
        Partial<Pick<BusinessBilling, 'razorpay'>>)
    | null;
  target: string | null;
  dodoStatus: string | null;
  elapsedMs: number;
  budgetMs: number;
}): BusinessResultOutcome {
  const dodo = input.dodoStatus?.toLowerCase() ?? null;
  if (dodo && FAILED.has(dodo)) return { kind: 'payment-failed' };
  if (dodo && CANCELLED.has(dodo)) return { kind: 'cancelled' };
  const b = input.billing;
  if (b?.status === 'past_due' || b?.status === 'on_hold') return { kind: 'payment-failed' };
  // A trial conversion: AutoPay approved, first debit at the trial end (D5).
  const rzp = b?.razorpay ?? null;
  if (
    rzp?.checkout?.state === 'authorized' &&
    (!input.target || rzp.checkout.planSlug === input.target)
  ) {
    return {
      kind: 'scheduled',
      planSlug: rzp.checkout.planSlug,
      firstChargeAt: rzp.checkout.firstChargeAt,
    };
  }
  if (b && b.hasPaidSubscription && (!input.target || b.billedPlan.slug === input.target)) {
    return { kind: 'confirmed', planName: b.billedPlan.displayName };
  }
  return input.elapsedMs >= input.budgetMs ? { kind: 'timeout' } : { kind: 'pending' };
}

/** BIL-FR-07: the plan a business is checking out to, kept across the redirect. */
export const targetPlanStorageKey = (businessId: string) => `billing.targetPlan.${businessId}`;

/**
 * The registry entry for one business's checkout target: session storage,
 * user scope (cleared on logout), 24 h at most. Read and write it with
 * `readStored`/`writeStored` and the user id.
 */
export function billingTargetKey(businessId: string): StorageKeyDef {
  return { ...STORAGE_KEYS.billingTarget, name: targetPlanStorageKey(businessId) };
}

// ── Query keys ─────────────────────────────────────────────────────────

/**
 * Per-business billing reads live under `['biz', businessId]`, so leaving a
 * business drops them (FND-FR-09); the account list is account-scoped.
 */
export const billingKeys = {
  all: (businessId: string) => queryKeys.businessResource(businessId, 'billing'),
  subscription: (businessId: string) =>
    queryKeys.businessResource(businessId, 'billing', { part: 'subscription' }),
  usage: (businessId: string) =>
    queryKeys.businessResource(businessId, 'billing', { part: 'usage' }),
  invoices: (businessId: string) =>
    queryKeys.businessResource(businessId, 'billing', { part: 'invoices' }),
  details: (businessId: string) =>
    queryKeys.businessResource(businessId, 'billing', { part: 'details' }),
  account: () => queryKeys.account.billing(),
  plans: () => queryKeys.account.plans(),
} as const;

/** The account billing row as the banner rule reads it (pa24 rail card). */
export function accountRowBanner(
  row: AccountBillingRow,
  now: Date = new Date(),
): BillingBanner | null {
  return billingBanner(
    {
      status: row.status,
      entitled: row.entitled,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      currentPeriodEnd: row.currentPeriodEnd,
      trialEndsAt: row.trialEndsAt,
      compUntil: row.compUntil,
      pastDueEndsAt: row.pastDueEndsAt,
      graceExpiresAt: null,
      planName: row.plan.displayName,
    },
    now,
  );
}

export type TrialIneligibleReason = NonNullable<BusinessBilling['trialIneligibleReason']>;

/**
 * pa25 and pa21: why a business started on Free instead of the trial.
 * Getters: each read is in the current UI language.
 */
export const TRIAL_INELIGIBLE_COPY: Readonly<Record<TrialIneligibleReason, string>> = {
  get trial_used() {
    return m.billing_cc_trial_used();
  },
  get gstin_used() {
    return m.billing_cc_trial_gstin_used();
  },
  get unverified_new_account() {
    return m.billing_cc_trial_unverified();
  },
};
