// CH-10: parameter types of OrderService's own helpers, named (they were
// written inline in the signatures). No field is new. Declarations only.
import type { Prisma } from '@prisma/client';
import type { DiscountTerms } from './order-pricing.interface';

/** The menu item fields `readyToServeOf` reads. */
export interface ReadyToServeItem {
  categoryId?: string;
  requiresKitchen?: boolean | null;
}

/** The step `withLockedOrder` runs on the locked order, in its transaction. */
export type LockedOrderStep<T> = (
  tx: Prisma.TransactionClient,
  order: Prisma.OrderGetPayload<object>,
) => Promise<T>;

/** The outlet fields `runningSchemes` reads. */
export interface SchemesOutlet {
  enabledFeatures?: string[] | null;
  timezone?: string | null;
  currency?: string | null;
}

/** The cart fields `resolveTillPromotions` reads. */
export interface TillPromotionsRequest {
  couponCode?: string;
  discount?: DiscountTerms;
  customerId?: string;
  orderType?: string;
}

/** The order fields that say whether its tax invoice is issued. */
export interface InvoiceFacts {
  invoiceNumber?: string | null;
  invoicedAt?: Date | null;
  pricing?: unknown;
  paymentStatus?: string | null;
}

/** The order's payment status (`assertCanEditSettledOrder`). */
export interface PaymentStatusFact {
  paymentStatus: string;
}
