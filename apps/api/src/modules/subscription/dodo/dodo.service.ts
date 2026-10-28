import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import DodoPayments from 'dodopayments';
import {
  DODO_CAPABILITIES,
  type BillingDetailsForGateway,
  type BillingGateway,
  type GatewayCheckoutInput,
  type GatewayProductInfo,
  type GatewaySubscriptionSnapshot,
} from '../billing-gateway';
import { billingConfig } from 'src/lib/billing/billing-config';

/** Billing address for Dodo: India only at launch (PRD 18 §3). */
function toDodoBilling(details: BillingDetailsForGateway | undefined) {
  if (!details?.state && !details?.pincode) return undefined;
  return {
    country: 'IN' as const,
    state: details.state ?? undefined,
    zipcode: details.pincode ?? undefined,
  };
}

@Injectable()
export class DodoService implements BillingGateway {
  readonly kind = 'dodo' as const;
  readonly capabilities = DODO_CAPABILITIES;

  /** Dodo invoices its own charges while it is merchant of record. */
  get issuesOwnInvoices(): boolean {
    return !billingConfig().merchantOfRecord;
  }
  private client: DodoPayments;
  private readonly logger = new Logger(DodoService.name);
  private readonly webhookSecret: string;

  constructor(private configService: ConfigService) {
    const apiKey = this.configService.get<string>('DODO_API_KEY');
    this.webhookSecret =
      this.configService.get<string>('DODO_WEBHOOK_SECRET') || '';
    const isTestMode =
      this.configService.get<string>('DODO_TEST_MODE') === 'true';

    if (!apiKey) {
      this.logger.warn('DODO_API_KEY not configured - Dodo payments disabled');
    }

    this.client = new DodoPayments({
      bearerToken: apiKey || '',
      environment: isTestMode ? 'test_mode' : 'live_mode',
      webhookKey: this.webhookSecret,
    });

    this.logger.log(
      `Dodo Payments initialized in ${isTestMode ? 'TEST' : 'LIVE'} mode`,
    );
    this.logger.log(
      `Webhook key configured: ${this.webhookSecret ? 'yes' : 'no'}`,
    );
  }

  /**
   * Hosted checkout for one business's subscription. Metadata is written by
   * our server (`restaurant_id`, `billing_user_id`, `plan_slug`, `env`) and
   * comes back signed in every webhook. GSTIN, legal name and billing state
   * go on the checkout so the invoice's place of supply is the business's
   * state (§3.7).
   */
  async createSubscriptionCheckout(input: GatewayCheckoutInput) {
    this.logger.log(`Creating checkout session for product ${input.productId}`);
    const checkout = await this.client.checkoutSessions.create({
      product_cart: [{ product_id: input.productId, quantity: 1 }],
      return_url: input.returnUrl,
      metadata: input.metadata,
      customer: input.customer.customerId
        ? { customer_id: input.customer.customerId }
        : { email: input.customer.email, name: input.customer.name },
      ...(input.billing?.taxId ? { tax_id: input.billing.taxId } : {}),
      ...(input.billing?.legalName
        ? { customer_business_name: input.billing.legalName }
        : {}),
      ...(toDodoBilling(input.billing)
        ? { billing_address: toDodoBilling(input.billing) }
        : {}),
    } as Parameters<DodoPayments['checkoutSessions']['create']>[0]);
    return {
      checkoutUrl: checkout.checkout_url as string,
      sessionId: checkout.session_id,
    };
  }

  async getSubscription(
    subscriptionId: string,
  ): Promise<GatewaySubscriptionSnapshot> {
    const s = await this.client.subscriptions.retrieve(subscriptionId);
    return {
      subscriptionId: s.subscription_id,
      status: s.status,
      productId: s.product_id,
      nextBillingDate: s.next_billing_date ?? null,
      previousBillingDate: s.previous_billing_date ?? null,
      recurringPreTaxAmount: s.recurring_pre_tax_amount ?? null,
      currency: s.currency ?? null,
      cancelAtNextBillingDate: !!s.cancel_at_next_billing_date,
      scheduledChange: s.scheduled_change
        ? {
            productId: s.scheduled_change.product_id,
            effectiveAt: s.scheduled_change.effective_at,
          }
        : null,
      metadata: (s.metadata ?? {}) as Record<string, string>,
    };
  }

  /**
   * Upgrade now (prorated, refused on a failed charge) or downgrade at the
   * next billing date (D8, BE-PA-18). Dodo 409s a second scheduled change
   * until the first is cancelled, and rejects changes while past due.
   */
  async changePlan(
    subscriptionId: string,
    productId: string,
    effectiveAt: 'immediately' | 'next_billing_date',
  ): Promise<void> {
    await this.client.subscriptions.changePlan(subscriptionId, {
      product_id: productId,
      quantity: 1,
      proration_billing_mode:
        effectiveAt === 'immediately' ? 'prorated_immediately' : 'do_not_bill',
      effective_at: effectiveAt,
      ...(effectiveAt === 'immediately'
        ? { on_payment_failure: 'prevent_change' as const }
        : {}),
    });
  }

  async cancelScheduledChange(subscriptionId: string): Promise<void> {
    await this.client.subscriptions.cancelChangePlan(subscriptionId);
  }

  /**
   * Cancel at the end of the paid period, or undo that (IDT-06). Immediate
   * cancellation is an admin action (phase B) and isn't offered here.
   */
  async setCancelAtPeriodEnd(
    subscriptionId: string,
    cancel: boolean,
  ): Promise<void> {
    await this.client.subscriptions.update(subscriptionId, {
      cancel_at_next_billing_date: cancel,
      ...(cancel ? { cancel_reason: 'cancelled_by_customer' as const } : {}),
    });
  }

  /**
   * Admin immediate cancel (platform-admin brief §4 step 15): Dodo ends the
   * subscription now; its `subscription.cancelled` event follows.
   */
  async cancelNow(subscriptionId: string): Promise<void> {
    await this.client.subscriptions.update(subscriptionId, {
      status: 'cancelled',
      cancel_reason: 'cancelled_by_merchant',
    } as unknown as Parameters<DodoPayments['subscriptions']['update']>[1]);
  }

  /**
   * The plan editor checks a product id against Dodo before saving (D22,
   * BE-PA-26). A 404 is "no such product"; anything else is a provider
   * error and propagates.
   */
  async describeProduct(productId: string): Promise<GatewayProductInfo | null> {
    try {
      const p = (await this.client.products.retrieve(productId)) as unknown as {
        product_id?: string;
        is_recurring?: boolean;
        price?: {
          price?: number;
          currency?: string;
          type?: string;
          payment_frequency_interval?: string;
          payment_frequency_count?: number;
        } | null;
      };
      const unit = p.price?.payment_frequency_interval?.toLowerCase();
      const every = p.price?.payment_frequency_count ?? 1;
      return {
        productId: p.product_id ?? productId,
        pricePaise: typeof p.price?.price === 'number' ? p.price.price : null,
        currency: p.price?.currency ?? null,
        recurring:
          p.is_recurring === true || p.price?.type === 'recurring_price',
        interval:
          unit === 'month' && every === 1
            ? 'month'
            : unit === 'year' && every === 1
              ? 'year'
              : null,
      };
    } catch (err) {
      if ((err as { status?: number })?.status === 404) return null;
      throw err;
    }
  }

  /**
   * Per-subscription GSTIN and legal name (§3.7). Behind
   * `DODO_PER_SUBSCRIPTION_TAX_ID` until Dodo confirms they can differ per
   * subscription for one customer; the billing address always goes.
   */
  async updateBillingDetails(
    subscriptionId: string,
    details: BillingDetailsForGateway,
  ): Promise<void> {
    const perSub = billingConfig().perSubscriptionTaxId;
    await this.client.subscriptions.update(subscriptionId, {
      ...(perSub
        ? {
            tax_id: details.taxId ?? null,
            customer_business_name: details.legalName ?? null,
          }
        : {}),
      ...(toDodoBilling(details) ? { billing: toDodoBilling(details) } : {}),
    } as Parameters<DodoPayments['subscriptions']['update']>[1]);
  }

  async updateMetadata(
    subscriptionId: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    await this.client.subscriptions.update(subscriptionId, { metadata });
  }

  async createPortalSession(customerId: string): Promise<{ url: string }> {
    const portal =
      await this.client.customers.customerPortal.create(customerId);
    return { url: portal.link };
  }

  /**
   * Create a customer in Dodo
   */
  async createCustomer(params: { email: string; name: string }) {
    return this.client.customers.create({
      email: params.email,
      name: params.name,
    });
  }

  /**
   * Get customer details
   */
  async getCustomer(customerId: string) {
    return this.client.customers.retrieve(customerId);
  }

  /**
   * Verify and unwrap webhook payload using SDK
   */
  verifyAndUnwrapWebhook(
    rawBody: string,
    headers: {
      webhookId: string;
      webhookSignature: string;
      webhookTimestamp: string;
    },
  ): any {
    if (!this.webhookSecret) {
      throw new Error('Webhook secret not configured');
    }

    try {
      return this.client.webhooks.unwrap(rawBody, {
        headers: {
          'webhook-id': headers.webhookId,
          'webhook-signature': headers.webhookSignature,
          'webhook-timestamp': headers.webhookTimestamp,
        },
      });
    } catch (error) {
      this.logger.error(`Failed to verify webhook signature: ${error.message}`);
      throw error;
    }
  }

  /**
   * Get list of products
   */
  async listProducts() {
    return this.client.products.list();
  }

  /**
   * Get product details
   */
  async getProduct(productId: string) {
    return this.client.products.retrieve(productId);
  }

  /**
   * Create a checkout session for a one-time order payment.
   * Requires DODO_ORDER_PRODUCT_ID env var pointing to a PWYW product.
   * Returns null if not configured.
   */
  async createOrderPaymentCheckout(params: {
    orderId: string;
    orderNumber: string;
    trackingToken: string;
    businessId: string;
    /** In the smallest unit of `currency` (CH-2b: ISO 4217 exponent). */
    amountInSmallestUnit: number;
    /**
     * The order's currency; recorded with the amount for settlement. Must
     * be `orderPaymentCurrency()` (the product's), which Dodo charges in.
     */
    currency: string;
    customerName: string;
    customerPhone: string;
    returnUrl: string;
  }) {
    const productId = this.configService.get<string>('DODO_ORDER_PRODUCT_ID');
    if (!productId) {
      this.logger.warn(
        'DODO_ORDER_PRODUCT_ID not configured — order payments via Dodo disabled',
      );
      return null;
    }
    if (params.currency.toUpperCase() !== this.orderPaymentCurrency()) {
      this.logger.warn(
        `Order ${params.orderNumber} is in ${params.currency}; the Dodo order product charges ${this.orderPaymentCurrency()}. Not offered.`,
      );
      return null;
    }

    this.logger.log(
      `Creating order payment checkout for ${params.orderNumber} (${params.amountInSmallestUnit} smallest units)`,
    );

    const checkout = await this.client.checkoutSessions.create({
      product_cart: [
        {
          product_id: productId,
          quantity: 1,
          amount: params.amountInSmallestUnit,
        },
      ],
      customer: {
        email: `order-${params.customerPhone.replace(/\D/g, '')}@pos.local`,
        name: params.customerName,
        phone_number: params.customerPhone,
      },
      return_url: params.returnUrl,
      metadata: {
        payment_type: 'customer_order',
        order_id: params.orderId,
        order_number: params.orderNumber,
        tracking_token: params.trackingToken,
        business_id: params.businessId,
        // What we asked Dodo to charge, written by our server. Settlement
        // applies this (Dodo's total_amount may include tax Dodo adds as the
        // merchant of record); total_amount − tax is only a cross-check.
        amount_minor: String(params.amountInSmallestUnit),
        currency: params.currency,
      },
    });

    return {
      checkoutUrl: checkout.checkout_url,
      sessionId: checkout.session_id,
    };
  }

  /**
   * CH-2b: the currency of the order product's price
   * (`DODO_ORDER_CURRENCY`, default INR). Dodo reads a cart line's `amount`
   * in the smallest unit of the product price's currency, whatever the
   * order's, so only orders in this currency can be charged through Dodo.
   */
  orderPaymentCurrency(): string {
    return (
      this.configService.get<string>('DODO_ORDER_CURRENCY') || 'INR'
    ).toUpperCase();
  }

  /**
   * Check if order payment via Dodo is configured
   */
  isOrderPaymentConfigured(): boolean {
    return !!this.configService.get<string>('DODO_ORDER_PRODUCT_ID');
  }
}
