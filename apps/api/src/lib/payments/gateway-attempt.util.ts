import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * BE-POS-06 (Q43): the pending gateway attempt per order. Pure helpers over a
 * Prisma (transaction) client, shared by the gateway settlement core, manual
 * payments and order cancellation, so every path that ends an attempt clears
 * it inside its own transaction.
 *
 * A row is `created` when our server makes the Stripe PaymentIntent or the
 * Razorpay order, and `armed` once the gateway may have taken the money. Only
 * an armed row guards the order ("don't charge the customer again").
 */
export const GATEWAY_ATTEMPT_STATES = ['created', 'armed'] as const;
export type GatewayAttemptState = (typeof GATEWAY_ATTEMPT_STATES)[number];

type AttemptClient = {
  pendingGatewayAttempt: Pick<
    Prisma.TransactionClient['pendingGatewayAttempt'],
    'findFirst' | 'deleteMany'
  >;
};

/**
 * The gateway says this charge took no money (Stripe intent canceled or back
 * to `requires_payment_method`; Razorpay payment `failed`). A definitive
 * failure: the order's attempt for it is cleared. Same 400 as before.
 */
export class GatewayChargeNotTakenException extends BadRequestException {}

export function gatewayAttemptPending(): ConflictException {
  return new ConflictException({
    code: 'GATEWAY_ATTEMPT_PENDING',
    message:
      "A card or online payment on this order hasn't been confirmed yet. Check it before taking another payment, so the customer isn't charged twice.",
  });
}

/**
 * Refuse a new payment while an armed attempt guards the order. Call after
 * the order row lock, inside the payment's transaction.
 */
export async function assertNoArmedGatewayAttempt(
  tx: AttemptClient,
  businessId: string,
  orderId: string,
): Promise<void> {
  const armed = await tx.pendingGatewayAttempt.findFirst({
    where: { businessId, orderId, state: 'armed' },
    select: { id: true },
  });
  if (armed) throw gatewayAttemptPending();
}

/**
 * Clear the order's attempt. With `refs`, only an attempt whose Stripe intent
 * id / Razorpay order id / Razorpay payment id is one of them (that charge
 * settled or definitively failed); without, any attempt (the order is fully
 * paid or cancelled, so there is nothing left to charge).
 */
export function clearGatewayAttempts(
  tx: AttemptClient,
  businessId: string,
  orderId: string,
  refs?: readonly string[],
): Promise<{ count: number }> {
  const known = (refs ?? []).filter((r) => typeof r === 'string' && r);
  if (refs && known.length === 0) return Promise.resolve({ count: 0 });
  return tx.pendingGatewayAttempt.deleteMany({
    where: {
      businessId,
      orderId,
      ...(refs && {
        OR: [{ reference: { in: known } }, { gatewayPaymentId: { in: known } }],
      }),
    },
  });
}

/**
 * CH-FX3: clear only the order's unarmed attempts (`created`: no charge ever
 * ran). For a settle that doesn't refuse an armed attempt first (a confirmed
 * self-report): an armed one may still have taken money, so it stays to
 * guard the order until the gateway settles or fails it.
 */
export function clearUnarmedGatewayAttempts(
  tx: AttemptClient,
  businessId: string,
  orderId: string,
): Promise<{ count: number }> {
  return tx.pendingGatewayAttempt.deleteMany({
    where: { businessId, orderId, state: 'created' },
  });
}
