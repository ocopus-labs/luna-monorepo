import type { BusinessId, OrderId, PaymentId, UserId } from '@ocopus/domain';
import type { Logger } from '@nestjs/common';
import type { Prisma, Refund } from '@prisma/client';
import type { CashDrawerService, DrawerWarning } from 'src/modules/cash-drawer';
import type { RefundRestockService } from 'src/modules/inventory';
import type { PrismaService } from 'src/modules/prisma';
import type { ProcessRefundDto } from '../dto';
import type { StripeGateway } from '../gateways/stripe.gateway';
import type { RazorpayService } from '../razorpay/razorpay.service';

export type Tx = Prisma.TransactionClient;

/** The gateways a refund can go back through. */
export type GatewayName = 'razorpay' | 'stripe';

/** Who asked for a refund and from where (audit). */
export interface RefundRequestContext {
  ipAddress?: string;
  userAgent?: string;
}

/** A refund request's client idempotency key and its body fingerprint. */
export interface RefundClientKey {
  key: string;
  hash: string;
}

/** The database a refund reads and writes outside its transaction. */
export type RefundDb = Pick<
  PrismaService,
  'payment' | 'order' | 'refund' | 'auditLog' | 'user' | '$transaction'
>;

/** What a settled refund settles for loyalty and coupons (BE-CUS-21). */
export interface RefundPromotionsInput {
  businessId: BusinessId;
  order: { id: string; pricing: unknown; discountsApplied?: unknown };
  orderPaymentStatus: string | undefined;
  /** The gateway already returned the money: never roll it back. */
  lenient?: boolean;
}

/** What the refund code needs from the payment facade. */
export interface RefundDeps {
  prisma: RefundDb;
  cashDrawer: Pick<CashDrawerService, 'recordTransaction'>;
  razorpay?: Pick<
    RazorpayService,
    'findRefundByKeyForBusiness' | 'createRefundForBusiness'
  >;
  stripe?: Pick<
    StripeGateway,
    'findRefundByKeyForBusiness' | 'refundForBusiness'
  >;
  restock?: Pick<RefundRestockService, 'plan' | 'post' | 'emit'>;
  logger: Pick<Logger, 'log' | 'warn' | 'error'>;
  /** BE-ORD-03: tell open order screens a refund changed the order. */
  notifyRefund: (
    businessId: BusinessId,
    ref: { orderId?: OrderId | null; paymentId?: PaymentId },
  ) => void;
  /** The cashier's warning for cash that left no drawer (never throws). */
  drawerWarningFor: (
    businessId: BusinessId,
    drawerRecorded: boolean | undefined,
  ) => Promise<DrawerWarning | undefined>;
  /** Loyalty and coupons on a settled refund, in its transaction. */
  settlePromotions: (tx: Tx, input: RefundPromotionsInput) => Promise<void>;
}

/** One `POST …/payments/:id/refund` request (amount already normalised). */
export interface RefundRequest {
  businessId: BusinessId;
  paymentId: PaymentId;
  staffId: UserId;
  dto: ProcessRefundDto;
  context?: RefundRequestContext;
}

/** A refund request headed for a gateway (`processGatewayRefund`). */
export interface GatewayRefundRequest extends RefundRequest {
  orderId: OrderId;
  gateway: GatewayName;
  clientKey: RefundClientKey;
}

/**
 * Steps 2 + 3 of a gateway refund for one reserved row: send it, then
 * finalise. `resume` = the row may already have reached the gateway.
 */
export interface GatewayRefundJob {
  businessId: BusinessId;
  refund: Refund;
  gateway: GatewayName;
  staffId: UserId;
  context: RefundRequestContext | undefined;
  resume: boolean;
}

/** A retried request answered from the refund its key already wrote. */
export interface RefundReplay {
  businessId: BusinessId;
  prior: Refund;
  paymentId: PaymentId;
  fingerprint: string;
  staffId: UserId;
  context?: RefundRequestContext;
}
