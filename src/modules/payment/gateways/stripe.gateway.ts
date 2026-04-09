import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import StripeConstructor from 'stripe';
import type { RefundCreateParams } from 'stripe/cjs/resources/Refunds.js';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import {
  PaymentGateway,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  RefundInput,
  RefundResult,
} from './payment-gateway.interface';

interface CachedBusinessClient {
  client: StripeConstructor.Stripe;
  webhookSecret: string;
  expiresAt: number;
}

@Injectable()
export class StripeGateway implements PaymentGateway {
  private readonly logger = new Logger(StripeGateway.name);
  readonly name = 'stripe';

  // Platform-level singleton (existing, for backward compat)
  private platformStripe: StripeConstructor.Stripe | null = null;
  private platformWebhookSecret: string = '';

  // Cache of per-business Stripe instances (keyed by businessId)
  // Invalidated when credentials change (simple TTL approach)
  private businessClients = new Map<string, CachedBusinessClient>();
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  constructor(
    private config: ConfigService,
    private credentialsService: PaymentCredentialsService,
  ) {
    // Platform-level init (optional)
    const secretKey = this.config.get<string>('STRIPE_SECRET_KEY');
    if (secretKey) {
      this.platformStripe = StripeConstructor(secretKey);
      this.platformWebhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', '');
      this.logger.log('Stripe gateway initialized (platform-level)');
    } else {
      this.logger.warn(
        'Stripe platform-level credentials not configured — businesses must provide their own',
      );
    }
  }

  get enabled(): boolean {
    return this.platformStripe !== null;
  }

  /**
   * Get Stripe client for a specific business.
   * Uses per-business credentials first, falls back to platform env vars.
   * Caches the client briefly to avoid re-decrypting on every call.
   */
  private async getClientForBusiness(
    businessId: string,
  ): Promise<{ client: StripeConstructor.Stripe; webhookSecret: string }> {
    // Check cache
    const cached = this.businessClients.get(businessId);
    if (cached && cached.expiresAt > Date.now()) {
      return { client: cached.client, webhookSecret: cached.webhookSecret };
    }

    // Fetch credentials (business-level or env fallback)
    const cred = await this.credentialsService.getCredential(
      businessId,
      'stripe',
    );
    if (!cred || !cred.secretKey) {
      throw new Error(`Stripe is not configured for business ${businessId}`);
    }

    const client = StripeConstructor(cred.secretKey);
    const webhookSecret = cred.webhookSecret || '';

    // Cache
    this.businessClients.set(businessId, {
      client,
      webhookSecret,
      expiresAt: Date.now() + StripeGateway.CACHE_TTL_MS,
    });

    return { client, webhookSecret };
  }

  /**
   * Invalidate cached client for a business (call after credential changes).
   */
  invalidateBusinessCache(businessId: string): void {
    this.businessClients.delete(businessId);
  }

  // ===== Per-business methods =====

  async createPaymentIntentForBusiness(
    businessId: string,
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult> {
    const { client } = await this.getClientForBusiness(businessId);
    const intent = await client.paymentIntents.create({
      amount: input.amount,
      currency: input.currency.toLowerCase(),
      metadata: { orderId: input.orderId, businessId, ...input.metadata },
      customer: input.customerId || undefined,
      receipt_email: input.customerEmail || undefined,
    });

    return {
      intentId: intent.id,
      clientSecret: intent.client_secret ?? '',
      status: intent.status,
    };
  }

  async confirmPaymentForBusiness(
    businessId: string,
    intentId: string,
  ): Promise<{ status: string }> {
    const { client } = await this.getClientForBusiness(businessId);
    const intent = await client.paymentIntents.retrieve(intentId);
    return { status: intent.status };
  }

  async refundForBusiness(
    businessId: string,
    input: RefundInput,
  ): Promise<RefundResult> {
    const { client } = await this.getClientForBusiness(businessId);
    const refund = await client.refunds.create({
      payment_intent: input.paymentIntentId,
      amount: input.amount,
      reason: (input.reason as RefundCreateParams.Reason) || undefined,
    });

    return {
      refundId: refund.id,
      status: refund.status || 'unknown',
      amount: refund.amount,
    };
  }

  async verifyWebhookSignatureForBusiness(
    businessId: string,
    payload: string | Buffer,
    signature: string,
  ): Promise<boolean> {
    try {
      const { client, webhookSecret } =
        await this.getClientForBusiness(businessId);
      if (!webhookSecret) return false;
      client.webhooks.constructEvent(payload, signature, webhookSecret);
      return true;
    } catch {
      return false;
    }
  }

  // ===== Platform-level methods (kept for backward compat) =====

  async createPaymentIntent(
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult> {
    if (!this.platformStripe) throw new Error('Stripe is not configured');
    const intent = await this.platformStripe.paymentIntents.create({
      amount: input.amount,
      currency: input.currency.toLowerCase(),
      metadata: { orderId: input.orderId, ...input.metadata },
      customer: input.customerId || undefined,
      receipt_email: input.customerEmail || undefined,
    });

    return {
      intentId: intent.id,
      clientSecret: intent.client_secret ?? '',
      status: intent.status,
    };
  }

  async confirmPayment(intentId: string): Promise<{ status: string }> {
    if (!this.platformStripe) throw new Error('Stripe is not configured');
    const intent = await this.platformStripe.paymentIntents.retrieve(intentId);
    return { status: intent.status };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (!this.platformStripe) throw new Error('Stripe is not configured');
    const refund = await this.platformStripe.refunds.create({
      payment_intent: input.paymentIntentId,
      amount: input.amount,
      reason: (input.reason as RefundCreateParams.Reason) || undefined,
    });

    return {
      refundId: refund.id,
      status: refund.status || 'unknown',
      amount: refund.amount,
    };
  }

  verifyWebhookSignature(payload: string | Buffer, signature: string): boolean {
    if (!this.platformStripe) return false;
    try {
      this.platformStripe.webhooks.constructEvent(
        payload,
        signature,
        this.platformWebhookSecret,
      );
      return true;
    } catch {
      return false;
    }
  }
}
