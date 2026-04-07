export interface CreatePaymentIntentInput {
  amount: number; // in smallest currency unit (paise/cents)
  currency: string; // INR, USD, etc.
  orderId: string;
  customerEmail?: string;
  customerId?: string; // gateway-specific customer ID
  metadata?: Record<string, string>;
}

export interface PaymentIntentResult {
  intentId: string;
  clientSecret: string;
  status: string;
}

export interface RefundInput {
  paymentIntentId: string;
  amount?: number; // partial refund amount in smallest unit, omit for full
  reason?: string;
}

export interface RefundResult {
  refundId: string;
  status: string;
  amount: number;
}

export interface PaymentGateway {
  readonly name: string;
  createPaymentIntent(
    input: CreatePaymentIntentInput,
  ): Promise<PaymentIntentResult>;
  confirmPayment(intentId: string): Promise<{ status: string }>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhookSignature(payload: string | Buffer, signature: string): boolean;
}
