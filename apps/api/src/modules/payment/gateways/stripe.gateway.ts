import { Injectable, Logger } from '@nestjs/common';
import { GatewayCredentialsMissingException } from 'src/lib/payments';
import StripeConstructor from 'stripe';
import type { RefundCreateParams } from 'stripe/cjs/resources/Refunds.js';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import {
  CreatePaymentIntentInput,
  PaymentIntentResult,
  PaymentIntentSnapshot,
  RefundInput,
  RefundResult,
} from './payment-gateway.interface';

interface CachedBusinessClient {
  client: StripeConstructor.Stripe;
  webhookSecret: string;
  expiresAt: number;
}

/**
 * Stripe on the business's own account only. There is no platform fallback
 * for customer payments (BE-RZP-20, ORD-15): `STRIPE_*` env keys are not read.
 */
@Injectable()
export class StripeGateway {
  private readonly logger = new Logger(StripeGateway.name);
  readonly name = 'stripe';

  // Cache of per-business Stripe instances (keyed by businessId)
  // Invalidated when credentials change (simple TTL approach)
  private businessClients = new Map<string, CachedBusinessClient>();
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  constructor(private credentialsService: PaymentCredentialsService) {}

  /**
   * Get Stripe client for a specific business, from its own credentials
   * only (GATEWAY_NOT_CONFIGURED otherwise).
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

    const cred = await this.credentialsService.getCredential(
      businessId,
      'stripe',
    );
    if (!cred || cred.source !== 'business' || !cred.secretKey) {
      // A clear 400 rather than a 500: the business has no Stripe keys of its
      // own (there is no platform fallback for customer payments, ORD-15).
      throw new GatewayCredentialsMissingException('stripe');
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
      // Server-set binding last, so caller metadata can never override it.
      metadata: { ...input.metadata, orderId: input.orderId, businessId },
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

  /**
   * Retrieve a PaymentIntent on the business's own Stripe account. Used to
   * bind a confirmed/webhooked intent to our order and read what was actually
   * received — never trust the client's or the event's copy alone.
   */
  async retrievePaymentIntentForBusiness(
    businessId: string,
    intentId: string,
  ): Promise<PaymentIntentSnapshot> {
    const { client } = await this.getClientForBusiness(businessId);
    const intent = await client.paymentIntents.retrieve(intentId);
    const latestCharge = intent.latest_charge;
    return {
      id: intent.id,
      status: intent.status,
      amount: intent.amount,
      amountReceived: intent.amount_received ?? 0,
      currency: String(intent.currency || '').toUpperCase(),
      metadata: (intent.metadata ?? {}) as Record<string, string>,
      paymentMethodType: intent.payment_method_types?.[0] ?? null,
      latestChargeId:
        typeof latestCharge === 'string'
          ? latestCharge
          : (latestCharge?.id ?? null),
    };
  }

  /**
   * Find a refund we already created for this PaymentIntent, by the
   * `metadata.refund_key` we set on create. Stripe's Idempotency-Key only
   * lives for 24h, so a resume after that must look the refund up instead of
   * relying on the key. Returns null when there is none.
   */
  async findRefundByKeyForBusiness(
    businessId: string,
    paymentIntentId: string,
    refundKey: string,
  ): Promise<RefundResult | null> {
    const { client } = await this.getClientForBusiness(businessId);
    const list = await client.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
    });
    const match = (list.data ?? []).find(
      (r) => r.metadata?.refund_key === refundKey,
    );
    return match
      ? {
          refundId: match.id,
          status: match.status || 'unknown',
          amount: match.amount,
        }
      : null;
  }

  async refundForBusiness(
    businessId: string,
    input: RefundInput,
  ): Promise<RefundResult> {
    const { client } = await this.getClientForBusiness(businessId);
    const refund = await client.refunds.create(
      {
        payment_intent: input.paymentIntentId,
        amount: input.amount,
        reason: (input.reason as RefundCreateParams.Reason) || undefined,
        ...(input.metadata && { metadata: input.metadata }),
      },
      input.idempotencyKey
        ? { idempotencyKey: input.idempotencyKey }
        : undefined,
    );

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
}
