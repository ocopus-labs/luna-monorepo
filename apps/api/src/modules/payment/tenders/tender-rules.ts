import { BadRequestException } from '@nestjs/common';

/** A tender as the pre-transaction rules read it. */
export interface TenderShape {
  method: string;
  returnCreditId?: string | null;
  tipAmount?: number | null;
  cashReceived?: number | null;
  amount?: number;
  split?: unknown;
}

/** The gateway a method names, when it is one (never typed in by staff). */
function gatewayLabel(method: string): string | null {
  if (method === 'razorpay') return 'Razorpay';
  if (method === 'stripe') return 'Stripe';
  return null;
}

/**
 * Razorpay / Stripe payments are only ever recorded by their settlement
 * (checkout verify, POS confirm, webhook) from what the gateway actually
 * received — never typed in by staff, where the amount and the gateway's
 * own record could disagree.
 */
export function assertManualMethod(method: string): void {
  // AG-02: "Paid to the app" is written by the app order's own create
  // transaction, for its whole total, and nowhere else.
  if (method === 'aggregator') {
    throw new BadRequestException({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
      message:
        'Payments to Swiggy or Zomato are recorded when the app order is placed. Choose how this customer paid instead.',
    });
  }
  const gateway = gatewayLabel(method);
  if (gateway) {
    throw new BadRequestException({
      code: 'GATEWAY_METHOD_NOT_MANUAL',
      message: `${gateway} payments are recorded automatically when the gateway confirms them. Take the payment through the ${gateway} option instead of recording it manually.`,
    });
  }
}
