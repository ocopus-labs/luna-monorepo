/**
 * The payment providers behind per-business billing (platform-admin brief
 * §3.3; billing-razorpay brief §2.2, BE-RZP-02).
 *
 * Two shapes share one vocabulary:
 * - `BillingGateway` (`BILLING_GATEWAY`): the Dodo adapter. It changes plans
 *   in place, has a reversible scheduled cancel and a hosted portal, and is
 *   only ever called for Dodo rows (`isDodoRow`). `FakeBillingGateway`
 *   stands in for it in e2e so nothing calls Dodo.
 * - `BillingGatewayV2` (`RZP_BILLING_GATEWAY`): a mandate gateway, which
 *   Razorpay is. A plan change is a new subscription, a cancel can't be
 *   undone, there is no portal; it creates, fetches, cancels and refunds.
 *   `RazorpayBillingClient` is the real one, `FakeRazorpayGateway` the e2e
 *   stand-in (BE-RZP-17).
 * Both report `capabilities`, so a caller branches on what the gateway can
 * do, never on its name. The gateway for a row is chosen per row from
 * `row.source`, never globally.
 */
export const BILLING_GATEWAY = Symbol('BILLING_GATEWAY');
/** The Razorpay-shaped gateway for new checkouts and Razorpay rows (null when off). */
export const RZP_BILLING_GATEWAY = Symbol('RZP_BILLING_GATEWAY');

export type BillingGatewayKind = 'dodo' | 'razorpay' | 'fake';

/** What a gateway can do (BE-RZP-02). */
export interface GatewayCapabilities {
  /** The plan of a live subscription can be changed in place (Dodo). */
  inPlaceChange: boolean;
  /** A scheduled cancel can be undone at the gateway (Dodo). */
  reversibleScheduledCancel: boolean;
  /** The gateway hosts a customer portal (Dodo). */
  hostedPortal: boolean;
}

export const DODO_CAPABILITIES: GatewayCapabilities = {
  inPlaceChange: true,
  reversibleScheduledCancel: true,
  hostedPortal: true,
};

export const MANDATE_CAPABILITIES: GatewayCapabilities = {
  inPlaceChange: false,
  reversibleScheduledCancel: false,
  hostedPortal: false,
};

export interface BillingDetailsForGateway {
  legalName?: string | null;
  /** GSTIN, upper-case. */
  taxId?: string | null;
  /** Two-letter (or GST two-digit mapped) state, sent as `billing.state`. */
  state?: string | null;
  pincode?: string | null;
}

export interface GatewayCheckoutInput {
  productId: string;
  customer: { customerId?: string | null; email: string; name: string };
  returnUrl: string;
  /** Server-written; Dodo signs it back to us in every webhook. */
  metadata: Record<string, string>;
  billing?: BillingDetailsForGateway;
}

export interface GatewaySubscriptionSnapshot {
  subscriptionId: string;
  status: string;
  productId: string;
  nextBillingDate: string | null;
  previousBillingDate: string | null;
  recurringPreTaxAmount: number | null;
  currency: string | null;
  cancelAtNextBillingDate: boolean;
  scheduledChange: { productId: string; effectiveAt: string } | null;
  metadata: Record<string, string>;
}

/** A Dodo product, as the plan editor validates it (D22, BE-PA-26). */
export interface GatewayProductInfo {
  productId: string;
  /** Recurring price in the smallest unit (paise), when Dodo reports one. */
  pricePaise: number | null;
  currency: string | null;
  recurring: boolean;
  /** The billing interval Dodo charges on (`month`/`year`), when it says. */
  interval: 'month' | 'year' | null;
}

export interface BillingGateway {
  readonly kind: 'dodo' | 'fake';
  readonly capabilities: GatewayCapabilities;
  /**
   * We, not the gateway, issue the GST invoice for its charges (Razorpay
   * brief §8, BE-INV-06): false for Dodo as merchant of record
   * (`DODO_MERCHANT_OF_RECORD`, default true), true for the fake and, from
   * phase B, Razorpay.
   */
  readonly issuesOwnInvoices: boolean;
  createSubscriptionCheckout(
    input: GatewayCheckoutInput,
  ): Promise<{ checkoutUrl: string; sessionId: string }>;
  /**
   * `immediately` = upgrade, prorated now, `on_payment_failure:
   * prevent_change`; `next_billing_date` = downgrade, scheduled (D8).
   */
  changePlan(
    subscriptionId: string,
    productId: string,
    effectiveAt: 'immediately' | 'next_billing_date',
  ): Promise<void>;
  cancelScheduledChange(subscriptionId: string): Promise<void>;
  setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<void>;
  /** Admin-only immediate cancel (§4 step 15): Dodo stops billing now. */
  cancelNow(subscriptionId: string): Promise<void>;
  /** The product, or null when Dodo has no such product. */
  describeProduct(productId: string): Promise<GatewayProductInfo | null>;
  updateBillingDetails(
    subscriptionId: string,
    details: BillingDetailsForGateway,
  ): Promise<void>;
  updateMetadata(
    subscriptionId: string,
    metadata: Record<string, string>,
  ): Promise<void>;
  getSubscription(subscriptionId: string): Promise<GatewaySubscriptionSnapshot>;
  createPortalSession(customerId: string): Promise<{ url: string }>;
}

// ── v2: mandate gateways (Razorpay) ───────────────────────────────────────

/** A gateway subscription, normalised (Razorpay's entity, unix → Date). */
export interface GatewaySubscriptionV2 {
  id: string;
  /** created | authenticated | active | pending | halted | paused | cancelled | completed | expired */
  status: string;
  planId: string;
  customerId: string | null;
  currentStart: Date | null;
  currentEnd: Date | null;
  chargeAt: Date | null;
  startAt: Date | null;
  endedAt: Date | null;
  createdAt: Date | null;
  paidCount: number;
  remainingCount: number | null;
  totalCount: number | null;
  /** Server-written notes, echoed back by Razorpay (no PII). */
  notes: Record<string, string>;
  /** Hosted authorisation page. */
  shortUrl: string | null;
  paymentMethod: string | null;
}

export interface GatewayPaymentV2 {
  id: string;
  /** created | authorized | captured | refunded | failed */
  status: string;
  amountPaise: number;
  currency: string;
  method: string | null;
  /** Display only, e.g. `UPI · r***@okhdfc` (never the full VPA or card). */
  masked: string | null;
  feePaise: number | null;
  feeTaxPaise: number | null;
  createdAt: Date | null;
  invoiceId: string | null;
  errorCode: string | null;
}

export interface GatewayPlanV2 {
  planId: string;
  /** monthly | yearly | weekly | daily */
  period: string;
  interval: number;
  amountPaise: number;
  currency: string;
  name: string | null;
  notes: Record<string, string>;
}

export interface CreateSubscriptionInput {
  /** The gateway plan (`plan_…`), chosen by the server. */
  planRef: string;
  totalCount: number;
  /** Future start (trial conversion, D5): authorise now, first debit then. */
  startAt?: Date | null;
  /** Deadline for the authorisation payment. */
  expireBy?: Date | null;
  /** Upfront amount in the authorisation transaction (phase C switches). */
  upfrontPaise?: number | null;
  upfrontLabel?: string | null;
  customerNotify: boolean;
  /** Server-written ids and slugs only: Razorpay echoes them (§10 Notes). */
  notes: Record<string, string>;
}

export interface CreatePlanInput {
  interval: 'month' | 'year';
  amountPaise: number;
  currency: string;
  name: string;
  description?: string | null;
  notes: Record<string, string>;
}

export interface Page<T> {
  items: T[];
  /** Pass back as `skip` for the next page; null at the end. */
  nextSkip: number | null;
}

/**
 * Gateway interface v2 (BE-RZP-02): what billing needs from a mandate
 * gateway. Every amount is integer paise and every call is server-chosen;
 * nothing from the client reaches it except the ids it verifies.
 */
export interface BillingGatewayV2 {
  readonly kind: 'razorpay' | 'fake';
  readonly capabilities: GatewayCapabilities;
  /** Mandate gateways are never merchant of record: we invoice (BE-INV-06). */
  readonly issuesOwnInvoices: true;
  /** `test` or `live` (the fake is `test`). Logged; the key never is. */
  readonly mode: 'test' | 'live';
  /** The public key id Checkout.js needs. Never the secret. */
  readonly publicKeyId: string;
  createSubscription(
    input: CreateSubscriptionInput,
  ): Promise<GatewaySubscriptionV2>;
  /** `atCycleEnd: false` = now. Allowed only once, on active/authenticated. */
  cancel(
    subscriptionId: string,
    opts: { atCycleEnd: boolean },
  ): Promise<GatewaySubscriptionV2>;
  getSubscription(subscriptionId: string): Promise<GatewaySubscriptionV2>;
  listSubscriptions(cursor: {
    skip: number;
    count: number;
  }): Promise<Page<GatewaySubscriptionV2>>;
  getPayment(paymentId: string): Promise<GatewayPaymentV2>;
  refund(
    paymentId: string,
    amountPaise: number,
    notes: Record<string, string>,
  ): Promise<{ refundId: string; status: string }>;
  /** The plan, or null when the gateway has no such plan. */
  describePlan(planId: string): Promise<GatewayPlanV2 | null>;
  listPlans(cursor: {
    skip: number;
    count: number;
  }): Promise<Page<GatewayPlanV2>>;
  createPlan(input: CreatePlanInput): Promise<GatewayPlanV2>;
  /** Checkout.js handler signature (timing-safe; UX only, never state). */
  verifyCheckoutSignature(input: {
    paymentId: string;
    subscriptionId: string;
    signature: string;
  }): boolean;
}

/** A gateway call failed: `transient` = worth retrying (network, 5xx, 429). */
export class GatewayCallError extends Error {
  constructor(
    readonly status: number | null,
    readonly code: string | null,
    readonly transient: boolean,
  ) {
    super(
      `gateway call failed (${status ?? 'network'}${code ? ` ${code}` : ''})`,
    );
    this.name = 'GatewayCallError';
  }
}
