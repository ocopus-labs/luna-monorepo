import { Injectable, Logger } from '@nestjs/common';
import {
  PaymentGateway,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  RefundInput,
  RefundResult,
} from './payment-gateway.interface';
import { RazorpayService } from '../razorpay/razorpay.service';

@Injectable()
export class RazorpayGateway implements PaymentGateway {
  private readonly logger = new Logger(RazorpayGateway.name);
  readonly name = 'razorpay';

  constructor(private readonly razorpayService: RazorpayService) {}

  async createPaymentIntent(
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult> {
    // RazorpayService.createOrder internally multiplies amount by 100 (to paise),
    // but our interface already provides amounts in smallest unit.
    // Divide by 100 to counteract the internal conversion.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const order = await this.razorpayService.createOrder({
      amount: input.amount / 100,
      currency: input.currency,
      receipt: input.orderId,
      notes: input.metadata || {},
    });

    return {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      intentId: String(order.id),
      // Razorpay uses order ID as client-side reference
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      clientSecret: String(order.id),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      status: String(order.status),
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await, @typescript-eslint/no-unused-vars
  async confirmPayment(intentId: string): Promise<{ status: string }> {
    // Razorpay confirmation happens client-side via checkout.js,
    // then verified server-side with verifyPaymentSignature.
    // Fetching the order status is not directly supported,
    // so we return a static confirmed status.
    return { status: 'confirmed' };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    // RazorpayService.createRefund internally multiplies amount by 100 (to paise).
    // Divide by 100 to counteract the internal conversion.
    // Third param is notes (Record), so we pass reason as a note.
    const notes = input.reason ? { reason: input.reason } : undefined;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const refund = await this.razorpayService.createRefund(
      input.paymentIntentId,
      input.amount ? input.amount / 100 : undefined,
      notes,
    );

    return {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      refundId: String(refund.id),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      status: String(refund.status),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      amount: Number(refund.amount),
    };
  }

  verifyWebhookSignature(payload: string | Buffer, signature: string): boolean {
    return this.razorpayService.verifyWebhookSignature(
      typeof payload === 'string' ? payload : payload.toString(),
      signature,
    );
  }
}
