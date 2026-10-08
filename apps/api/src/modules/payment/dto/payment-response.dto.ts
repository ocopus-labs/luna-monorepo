import type {
  OrderPaymentMethod,
  OrderPaymentStatus,
  PaymentRowStatus,
  RefundGateway,
} from '@ocopus/domain';

/**
 * Response shapes for the payment money path, for the OpenAPI document only
 * (the services return Prisma rows; nothing here validates or transforms).
 * `Decimal` columns serialise as strings ("12.50"); derived balances are
 * numbers.
 */

export class PaymentDto {
  id: string;
  restaurantId: string;
  orderId: string;
  orderNumber: string;
  paymentNumber: string;
  /** Decimal as a string, e.g. "120.00". */
  amount: string;
  currency: string;
  method: OrderPaymentMethod;
  status: PaymentRowStatus;
  gateway?: string | null;
  gatewayPaymentId?: string | null;
  /** Refund entries recorded on the payment (JSON). */
  refunds: Record<string, unknown>[];
  processedBy?: string | null;
  processedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export class CreatePaymentResponseDto {
  message: string;
  payment: PaymentDto;
  /** Cash change due back, when cash received exceeds the amount. */
  change?: number;
  orderPaymentStatus: OrderPaymentStatus;
  remainingBalance: number;
  /**
   * Cash payments only (BE-FIN-24): false when no cash drawer was open, so
   * this cash is in no drawer's reconciliation.
   */
  drawerRecorded?: boolean;
}

export class ConfirmSelfReportResponseDto {
  message: string;
  payment: PaymentDto;
  orderPaymentStatus: OrderPaymentStatus;
  remainingBalance: number;
}

export class RejectSelfReportResponseDto {
  message: string;
  /** The self-report, now `cancelled`. The order is not touched. */
  payment: PaymentDto;
}

export class RefundResponseDto {
  message: string;
  payment: PaymentDto;
  refundAmount: number;
  /** Absent when a resumed gateway refund had already been finalised. */
  orderPaymentStatus?: OrderPaymentStatus;
  balanceDue?: number;
  /** Set when the refund went back through a gateway. */
  gateway?: RefundGateway;
  gatewayRefundId?: string;
  gatewayRefundStatus?: string;
  /** True when this call completed an earlier, unconfirmed gateway refund. */
  resumedPendingRefund?: boolean;
  /** True when an `idempotencyKey` retry returned the existing refund. */
  idempotentReplay?: boolean;
  /**
   * Cash refunds only (BE-FIN-24): false when no cash drawer was open, so
   * this cash-out is in no drawer's reconciliation.
   */
  drawerRecorded?: boolean;
}
