import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import StripeConstructor from 'stripe';
import type { RefundCreateParams } from 'stripe/cjs/resources/Refunds.js';
import {
  PaymentGateway,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  RefundInput,
  RefundResult,
} from './payment-gateway.interface';

@Injectable()
export class StripeGateway implements PaymentGateway {
  private readonly logger = new Logger(StripeGateway.name);
  readonly name = 'stripe';
  private stripe: StripeConstructor.Stripe | null = null;
  private webhookSecret: string = '';

  constructor(private config: ConfigService) {
    const secretKey = this.config.get<string>('STRIPE_SECRET_KEY');
    if (secretKey) {
      this.stripe = StripeConstructor(secretKey);
      this.webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', '');
      this.logger.log('Stripe gateway initialized');
    } else {
      this.logger.warn('Stripe not configured — STRIPE_SECRET_KEY missing');
    }
  }

  get enabled(): boolean {
    return this.stripe !== null;
  }

  async createPaymentIntent(
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult> {
    if (!this.stripe) throw new Error('Stripe is not configured');
    const intent = await this.stripe.paymentIntents.create({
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
    if (!this.stripe) throw new Error('Stripe is not configured');
    const intent = await this.stripe.paymentIntents.retrieve(intentId);
    return { status: intent.status };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    if (!this.stripe) throw new Error('Stripe is not configured');
    const refund = await this.stripe.refunds.create({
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
    if (!this.stripe) return false;
    try {
      this.stripe.webhooks.constructEvent(
        payload,
        signature,
        this.webhookSecret,
      );
      return true;
    } catch {
      return false;
    }
  }
}
