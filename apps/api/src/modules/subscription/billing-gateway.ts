/**
 * The payment provider behind per-business billing (platform-admin brief
 * §3.3). `DodoService` is the real one; `FakeBillingGateway` stands in for
 * e2e runs (`BILLING_GATEWAY=fake`, refused in production) so no test ever
 * calls Dodo. Billing code depends on this interface only.
 */
export const BILLING_GATEWAY = Symbol('BILLING_GATEWAY');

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
