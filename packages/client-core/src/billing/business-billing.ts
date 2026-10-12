import { unwrap, type Schema } from '@ocopus/contract';
import { GSTIN_PATTERN, INDIAN_STATES } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { formatDate } from '../format/date';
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
    await unwrap(client.api.GET('/api/v1/business/{businessId}/billing/subscription', biz(businessId)))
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
  const name = INDIAN_STATES.find((s) => s.gstCode === gstinStateCode)?.name ?? `state ${gstinStateCode}`;
  return `Your GSTIN is registered in ${name}; choose ${name}.`;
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
  if (name && name.length < 2) e.legalName = 'Enter the name on your GST registration or PAN.';
  const gstin = f.gstin.replace(/\s+/g, '').toUpperCase();
  if (gstin && !GSTIN_PATTERN.test(gstin)) {
    e.gstin = 'A GSTIN is 15 characters, like 27AAPFU0939F1ZV.';
  }
  if (!f.stateCode) {
    e.stateCode = 'Choose the state the business is registered in.';
  } else if (gstin && !e.gstin && gstin.slice(0, 2) !== f.stateCode) {
    e.stateCode = gstinStateMismatch(gstin.slice(0, 2));
  }
  if (gstin && !f.addressLine1.trim()) {
    e.addressLine1 = 'Enter the address on the GST registration. It goes on the tax invoice.';
  }
  if (gstin && !f.city.trim()) e.city = 'Enter the city on the GST registration.';
  if (f.pincode.trim() && !/^[1-9]\d{5}$/.test(f.pincode.trim())) {
    e.pincode = 'A pincode is six digits.';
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
    await unwrap(client.api.GET('/api/v1/business/{businessId}/billing/billing-details', biz(businessId)))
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
export type AutopayGateway = Exclude<
  Schema<'BusinessCheckoutResponseDto'>['gateway'],
  'dodo'
>;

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
  const per = s.interval === 'year' ? 'a year' : 'a month';
  const recurring = `${rupees(s.amountPaise)} ${per}`;
  const breakdown =
    s.taxPaise > 0
      ? `${rupees(s.pricePaise)} + ${gstRatePercent}% GST`
      : `${rupees(s.pricePaise)}, GST included`;
  const first = s.firstChargeAt
    ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone }).format(
        new Date(s.firstChargeAt),
      )
    : null;
  const firstDebit = first ? `First debit on ${first}` : 'First debit today';
  const approval = first
    ? `You’ll approve AutoPay of ${recurring} (${breakdown}). Nothing is charged until ${first}, when your trial ends. Your bank or UPI app tells you before each debit, and you can cancel any time.`
    : `You’ll approve AutoPay of ${recurring} (${breakdown}), starting today. Your bank or UPI app tells you before each debit, and you can cancel any time.`;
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
    client.api.DELETE('/api/v1/business/{businessId}/billing/change-plan/scheduled', biz(businessId)),
  );
}

export async function cancelBusinessPlan(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/billing/cancel', biz(businessId)));
}

export async function resumeBusinessPlan(client: PolicyClient, businessId: string): Promise<void> {
  await unwrap(client.api.POST('/api/v1/business/{businessId}/billing/resume', biz(businessId)));
}

export async function openBusinessPortal(client: PolicyClient, businessId: string): Promise<string> {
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

export async function moveMigratedPlan(client: PolicyClient, toBusinessId: string): Promise<string> {
  return (
    await unwrap(client.api.POST('/api/v1/subscription/move-plan', { body: { toBusinessId } }))
  ).primaryBusinessId;
}

// ── Rules ──────────────────────────────────────────────────────────────

export type BillingTone = 'success' | 'warning' | 'destructive' | 'info' | 'neutral';

type StatusInput = Pick<
  BusinessBilling,
  'status' | 'entitled' | 'source' | 'cancelAtPeriodEnd' | 'currentPeriodEnd' | 'trialEndsAt' | 'compUntil'
>;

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
  if (s.status === 'past_due') return { label: 'Payment failed', tone: 'destructive' };
  if (s.status === 'on_hold') return { label: 'On hold', tone: 'destructive' };
  if (s.entitled === 'trial' && s.trialEndsAt) {
    const d = daysLeft(s.trialEndsAt, now);
    return { label: `Trial · ${d} ${d === 1 ? 'day' : 'days'} left`, tone: 'info' };
  }
  if (s.entitled === 'comp' && s.compUntil) {
    return { label: `Free until ${short(s.compUntil)}`, tone: 'info' };
  }
  if (s.entitled === 'paid' && s.cancelAtPeriodEnd && s.currentPeriodEnd) {
    return { label: `Cancels ${short(s.currentPeriodEnd)}`, tone: 'warning' };
  }
  if (s.status === 'canceled' && s.entitled === 'paid' && s.currentPeriodEnd) {
    return { label: `Ends ${short(s.currentPeriodEnd)}`, tone: 'warning' };
  }
  if (s.entitled === 'paid') return { label: 'Active', tone: 'success' };
  return { label: 'Free', tone: 'neutral' };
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
    'plan' | 'billedPlan' | 'status' | 'entitled' | 'hasPaidSubscription' | 'cancelAtPeriodEnd' | 'pendingPlan' | 'pendingPlanEffectiveAt' | 'canManage'
  > &
    Partial<Pick<BusinessBilling, 'gateway' | 'razorpay'>>,
  target: Plan,
  /** The plan list, for the billed plan's price (upgrade vs downgrade). */
  plans: readonly Plan[],
): BusinessPlanAction {
  const current = b.hasPaidSubscription ? b.billedPlan : b.plan;
  const paid = b.hasPaidSubscription && b.entitled !== 'free';
  if (target.slug === current.slug && (paid || isFreePlan(target))) return { kind: 'current' };
  if (!b.canManage) return { kind: 'blocked', reason: 'Only the owner can change the plan.' };
  // AutoPay already approved for a later start (trial conversion, D5).
  if (b.razorpay?.checkout?.state === 'authorized') {
    return {
      kind: 'blocked',
      reason:
        b.razorpay.checkout.planSlug === target.slug
          ? 'AutoPay is approved for this plan; it starts when the trial ends.'
          : 'AutoPay is already approved for this business; it starts when the trial ends.',
    };
  }
  // Changing or cancelling an AutoPay (Razorpay) plan opens in phase C.
  if (paid && b.gateway === 'razorpay') {
    return {
      kind: 'blocked',
      reason: 'Changing an AutoPay plan here opens soon. Email support and we’ll switch it for you.',
    };
  }
  if (b.status === 'past_due' || b.status === 'on_hold') {
    return { kind: 'blocked', reason: 'Update the payment method before changing plans.' };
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
    return { kind: 'blocked', reason: 'Keep the plan first, then change it.' };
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
  | 'grace';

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
  'status' | 'entitled' | 'cancelAtPeriodEnd' | 'currentPeriodEnd' | 'trialEndsAt' | 'compUntil' | 'pastDueEndsAt' | 'graceExpiresAt' | 'planName'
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
      title: 'The plan is on hold',
      body: "We couldn't collect the payment, so this business is on the Free plan. Paid features are read-only for now.",
      action: 'Choose a plan',
    };
  }
  if (s.status === 'past_due') {
    return {
      kind: 'past-due',
      tone: 'destructive',
      title: 'Payment failed',
      body: s.pastDueEndsAt
        ? `Everything keeps working until ${date(s.pastDueEndsAt)}. Update the payment method to keep ${s.planName}.`
        : `Update the payment method to keep ${s.planName}.`,
      action: 'Update payment method',
    };
  }
  if (s.graceExpiresAt && Date.parse(s.graceExpiresAt) > now.getTime()) {
    return {
      kind: 'grace',
      tone: 'warning',
      title: 'Some features are read-only',
      body: `Features this plan doesn't include switch off on ${date(s.graceExpiresAt)}.`,
      action: 'Choose a plan',
    };
  }
  if (s.entitled === 'trial' && s.trialEndsAt && daysLeft(s.trialEndsAt, now) <= 3) {
    const d = daysLeft(s.trialEndsAt, now);
    return {
      kind: 'trial-ending',
      tone: 'info',
      title: d <= 0 ? 'Your trial ends today' : `Your trial ends in ${d} ${d === 1 ? 'day' : 'days'}`,
      body: `After ${date(s.trialEndsAt)} this business moves to the Free plan unless you choose a plan.`,
      action: `Keep ${s.planName}`,
    };
  }
  if (s.entitled === 'comp' && s.compUntil && daysLeft(s.compUntil, now) <= 14) {
    return {
      kind: 'comp-ending',
      tone: 'info',
      title: `Free ${s.planName} ends ${date(s.compUntil)}`,
      body: 'Choose a plan for this business to keep it, or it moves to the Free plan.',
      action: `Keep ${s.planName}`,
    };
  }
  if (s.cancelAtPeriodEnd && s.currentPeriodEnd && s.entitled === 'paid') {
    return {
      kind: 'cancel-scheduled',
      tone: 'warning',
      title: `${s.planName} ends ${date(s.currentPeriodEnd)}`,
      body: 'After that this business moves to the Free plan.',
      action: 'Keep the plan',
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
export function accountRowBanner(row: AccountBillingRow, now: Date = new Date()): BillingBanner | null {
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

/** pa25 and pa21: why a business started on Free instead of the trial. */
export const TRIAL_INELIGIBLE_COPY: Readonly<Record<TrialIneligibleReason, string>> = {
  trial_used: 'You have already used your free trial on another business.',
  gstin_used: 'That GSTIN has already had a free trial.',
  unverified_new_account: 'Verify your email first to get the free trial on your next business.',
};
