import type { Prisma } from '@prisma/client';

/**
 * The loyalty work the payment money path does inside its own transactions
 * (earn on settlement, reverse/give back on refund), as a port: the loyalty
 * module provides it (`useExisting: LoyaltyService`), so the payment service
 * doesn't import the loyalty module (BND-2: barrel imports in touched files;
 * the barrel pulls the loyalty controller into every payment spec).
 */
export const PAYMENT_LOYALTY = Symbol('PAYMENT_LOYALTY');

export interface PaymentLoyalty {
  /** Settle a bill's refunds against its earn and redemption (BE-CUS-21). */
  settleRefundsTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
  ): Promise<unknown>;
  /** Earn on a settled bill (QA P2-8), under its own savepoint. */
  earnOnCompletionTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    order: {
      id: string;
      customerId: string;
      status: string;
      paymentStatus: string;
      pricing: unknown;
      orderNumber: string;
    },
  ): Promise<void>;
}
