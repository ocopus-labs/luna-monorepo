import { Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  DODO_CAPABILITIES,
  type BillingDetailsForGateway,
  type BillingGateway,
  type GatewayCheckoutInput,
  type GatewayProductInfo,
  type GatewaySubscriptionSnapshot,
} from './billing-gateway';
import type { DodoEventPayload } from './billing-webhook.service';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import {
  billingConfig,
  chargeForPrice,
  rateBpOf,
  splitPlatformTax,
} from 'src/lib/billing';

type Sink = (eventId: string, payload: DodoEventPayload) => Promise<unknown>;

interface FakeSub {
  id: string;
  productId: string;
  amount: number;
  metadata: Record<string, string>;
  start: Date;
  end: Date;
  cancelAtNext: boolean;
  scheduled: { productId: string; effectiveAt: string } | null;
  customerId: string;
}

/**
 * Stand-in for Dodo, for Dodo rows, in e2e runs (`BILLING_GATEWAY=fake`; `billingConfig()`
 * refuses it in production). It never calls the network. Checkout returns
 * the server's own return URL and, a moment later, feeds signed-equivalent
 * `subscription.active` + `payment.succeeded` events through the real
 * webhook handler (claim, ordering, ledger), so the e2e exercises the same
 * code a Dodo delivery does.
 */
export class FakeBillingGateway implements BillingGateway {
  readonly kind = 'fake' as const;
  readonly capabilities = DODO_CAPABILITIES;
  /** The fake stands in for a non-merchant-of-record gateway (Razorpay). */
  readonly issuesOwnInvoices = true;
  private readonly logger = new Logger(FakeBillingGateway.name);
  private readonly subs = new Map<string, FakeSub>();
  private sink: Sink | null = null;
  private priceOf: (productId: string) => Promise<number> = async () => 0;

  connect(sink: Sink, priceOf: (productId: string) => Promise<number>) {
    this.sink = sink;
    this.priceOf = priceOf;
  }

  private emit(
    type: string,
    sub: FakeSub,
    extra: Record<string, unknown> = {},
  ) {
    const payload: DodoEventPayload = {
      business_id: 'fake',
      type,
      timestamp: new Date().toISOString(),
      data: {
        payload_type: type.startsWith('payment') ? 'Payment' : 'Subscription',
        subscription_id: sub.id,
        product_id: sub.productId,
        status: 'active',
        metadata: sub.metadata,
        customer: { customer_id: sub.customerId },
        previous_billing_date: sub.start.toISOString(),
        next_billing_date: sub.end.toISOString(),
        recurring_pre_tax_amount: sub.amount,
        currency: 'INR',
        subscription_period_interval: 'Month',
        cancel_at_next_billing_date: sub.cancelAtNext,
        ...extra,
      },
    };
    const sink = this.sink;
    if (!sink) return;
    setTimeout(() => {
      sink(`fake_${randomUUID()}`, payload).catch((err) =>
        this.logger.warn(`fake event ${type} failed: ${err}`),
      );
    }, 300);
  }

  async createSubscriptionCheckout(input: GatewayCheckoutInput) {
    const now = new Date();
    const end = new Date(now);
    end.setUTCMonth(end.getUTCMonth() + 1);
    const sub: FakeSub = {
      id: `fake_sub_${randomUUID()}`,
      productId: input.productId,
      amount: await this.priceOf(input.productId),
      metadata: input.metadata,
      start: now,
      end,
      cancelAtNext: false,
      scheduled: null,
      customerId: input.customer.customerId || `fake_cus_${randomUUID()}`,
    };
    this.subs.set(sub.id, sub);
    const cfg = billingConfig();
    // Plans v2 prices are ex-GST (D2): charge price × (1 + rate), to the
    // paisa. A GST-inclusive product charges the price as it is; either way
    // our invoice splits the charged amount.
    const total = cfg.pricesTaxExclusive
      ? chargeForPrice(sub.amount, rateBpOf(cfg.gstRatePercent))
      : sub.amount;
    const taxable = splitPlatformTax(
      total,
      rateBpOf(cfg.gstRatePercent),
      'inter',
    ).taxablePaise;
    this.emit('subscription.active', sub);
    this.emit('payment.succeeded', sub, {
      payload_type: 'Payment',
      payment_id: `fake_pay_${randomUUID()}`,
      total_amount: total,
      tax: total - taxable,
      created_at: now.toISOString(),
      invoice_url: `${primaryFrontendUrl()}/credits`,
    });
    return {
      checkoutUrl: input.returnUrl,
      sessionId: `fake_cs_${randomUUID()}`,
    };
  }

  private get(id: string): FakeSub {
    const sub = this.subs.get(id);
    if (!sub) throw new Error(`fake subscription ${id} not found`);
    return sub;
  }

  async changePlan(
    subscriptionId: string,
    productId: string,
    effectiveAt: 'immediately' | 'next_billing_date',
  ) {
    const sub = this.get(subscriptionId);
    if (effectiveAt === 'next_billing_date') {
      sub.scheduled = { productId, effectiveAt: sub.end.toISOString() };
      return;
    }
    sub.productId = productId;
    sub.amount = await this.priceOf(productId);
    this.emit('subscription.plan_changed', sub);
  }

  async cancelScheduledChange(subscriptionId: string) {
    this.get(subscriptionId).scheduled = null;
  }

  async setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean) {
    const sub = this.get(subscriptionId);
    sub.cancelAtNext = cancel;
    this.emit('subscription.updated', sub);
  }

  async cancelNow(subscriptionId: string) {
    const sub = this.get(subscriptionId);
    sub.cancelAtNext = false;
    this.emit('subscription.cancelled', sub, {
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
    });
  }

  /** Any product id is known except one containing `missing` (e2e). */
  async describeProduct(productId: string): Promise<GatewayProductInfo | null> {
    if (!productId || productId.includes('missing')) return null;
    return {
      productId,
      pricePaise: null,
      currency: 'INR',
      recurring: true,
      interval: productId.includes('yearly') ? 'year' : 'month',
    };
  }

  async updateBillingDetails(_id: string, _details: BillingDetailsForGateway) {}

  async updateMetadata(
    subscriptionId: string,
    metadata: Record<string, string>,
  ) {
    const sub = this.subs.get(subscriptionId);
    if (sub) sub.metadata = { ...sub.metadata, ...metadata };
  }

  async getSubscription(
    subscriptionId: string,
  ): Promise<GatewaySubscriptionSnapshot> {
    const sub = this.get(subscriptionId);
    return {
      subscriptionId: sub.id,
      status: 'active',
      productId: sub.productId,
      nextBillingDate: sub.end.toISOString(),
      previousBillingDate: sub.start.toISOString(),
      recurringPreTaxAmount: sub.amount,
      currency: 'INR',
      cancelAtNextBillingDate: sub.cancelAtNext,
      scheduledChange: sub.scheduled,
      metadata: sub.metadata,
    };
  }

  async createPortalSession(_customerId: string) {
    return { url: `${primaryFrontendUrl()}/dashboard/billing?portal=fake` };
  }
}
