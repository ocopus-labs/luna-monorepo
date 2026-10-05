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
  /** Sent as Stripe's Idempotency-Key: a retry returns the same refund. */
  idempotencyKey?: string;
  metadata?: Record<string, string>;
}

export interface RefundResult {
  refundId: string;
  status: string;
  amount: number;
}

/** The subset of a Stripe PaymentIntent the settlement binds against. */
export interface PaymentIntentSnapshot {
  id: string;
  status: string;
  /** Minor units. */
  amount: number;
  /** Minor units actually received (0 until it succeeds). */
  amountReceived: number;
  currency: string;
  metadata: Record<string, string>;
  /** Stripe's payment method type, e.g. 'card'. */
  paymentMethodType: string | null;
  latestChargeId: string | null;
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
