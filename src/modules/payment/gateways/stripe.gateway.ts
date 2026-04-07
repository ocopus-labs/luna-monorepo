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
  private stripe: StripeConstructor.Stripe;
  private webhookSecret: string;

  constructor(private config: ConfigService) {
    this.stripe = StripeConstructor(
      this.config.getOrThrow('STRIPE_SECRET_KEY'),
    );
    this.webhookSecret = this.config.getOrThrow('STRIPE_WEBHOOK_SECRET');
  }

  async createPaymentIntent(
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult> {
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
    const intent = await this.stripe.paymentIntents.retrieve(intentId);
    return { status: intent.status };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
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
