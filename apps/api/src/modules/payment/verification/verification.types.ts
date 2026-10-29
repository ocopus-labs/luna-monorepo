import type { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';
import type { OrderMoneyChangeCause } from 'src/lib/events/order.events';
import type { PaymentTxDeps } from '../tenders';

export type Tx = Prisma.TransactionClient;

/** The order (and payment) an `order.money_changed` event names. */
export interface MoneyChangeRef {
  orderId?: string | null;
  paymentId?: string;
}

/** What the verification code needs from the facade. */
export interface VerificationDeps {
  prisma: Pick<PrismaService, 'payment' | 'device' | '$transaction'>;
  /** The invoice number and the loyalty earn of a settling payment. */
  tx: PaymentTxDeps;
  /** BE-ORD-03: tell open order screens, after the write committed. */
  notify: (
    businessId: string,
    ref: MoneyChangeRef,
    cause: OrderMoneyChangeCause,
  ) => void;
}

/** A manager's decision on one offline UPI payment (OFF-06). */
export interface UpiDecision {
  businessId: string;
  paymentId: string;
  userId: string;
  /** Disputes only: stays in the manager-only audit log. */
  note?: string;
}

/** Who acted on a self-report, and where from (audit). */
export interface SelfReportActorContext {
  ipAddress?: string;
  userAgent?: string;
}

/** Staff acting on a customer's self-reported payment. */
export interface SelfReportDecision {
  businessId: string;
  paymentId: string;
  staffId: string;
  /** The version of the report staff looked at (ISO timestamp). */
  expectedUpdatedAt: string;
  /** Rejections only: why no money arrived. */
  reason?: string;
  context?: SelfReportActorContext;
}
