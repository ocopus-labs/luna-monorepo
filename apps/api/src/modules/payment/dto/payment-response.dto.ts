import { ApiProperty } from '@nestjs/swagger';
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
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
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

/**
 * Cash that went into no drawer (load benchmark #5): the money was recorded,
 * but no drawer session was open. Sent only when the business has opened a
 * drawer before, so the POS can show it as-is; businesses that never use
 * drawers just get `drawerRecorded: false`.
 */
export class DrawerWarningDto {
  /** `CASH_NOT_IN_DRAWER` (see `ERROR_CODES`). Not an error. */
  code: 'CASH_NOT_IN_DRAWER';
  /** Ready-to-show sentence for the cashier. */
  message: string;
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
  /** Present when `drawerRecorded` is false and the business uses drawers. */
  drawerWarning?: DrawerWarningDto;
  /**
   * QA P0-3: a manager's `lateCash` landed in this (closed) drawer session,
   * whose expected amount and variance were recomputed.
   */
  lateCash?: LateCashDto;
}

export class LateCashDto {
  sessionId: string;
}

export class CreateSplitPaymentResponseDto {
  /** QA P0-3: a manager's cash part landed late in this closed session. */
  lateCash?: LateCashDto;
  message: string;
  /** One row per part, in request order. */
  payments: PaymentDto[];
  orderPaymentStatus: OrderPaymentStatus;
  remainingBalance: number;
  /**
   * Splits with a cash part only: false when no cash drawer was open, so
   * the cash parts are in no drawer's reconciliation.
   */
  drawerRecorded?: boolean;
  /** Present when `drawerRecorded` is false and the business uses drawers. */
  drawerWarning?: DrawerWarningDto;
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

/**
 * QA P2-13: a card / UPI (any non-cash) payment refunded in cash. The refund
 * went through (with the reason it needs); the client shows this.
 */
export class RefundWarningDto {
  code: 'REFUND_CASH_FOR_NON_CASH';
  message: string;
  /** How the refunded payment was made (`card`, `upi`, …). */
  paidBy: string;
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
  /** Present when `drawerRecorded` is false and the business uses drawers. */
  drawerWarning?: DrawerWarningDto;
  /** QA P2-13: a non-cash payment refunded in cash. */
  refundWarning?: RefundWarningDto;
}

// ── Split bill (QA P2-1) ────────────────────────────────────────────────

export class BillSplitShareLineDto {
  lineId: string;
  name: string;
  quantity: number;
  /** The line's price for `quantity`, before discount, service and tax. */
  amount: number;
}

export class BillSplitTaxLineDto {
  /** CGST, SGST, IGST, VAT, … or `Tax` for a flat rate. */
  name: string;
  amount: number;
}

/** What one split payment covers (also stored as `payments.receipt.split`). */
export class BillSplitShareDto {
  @ApiProperty({ enum: ['equal', 'items'] })
  mode: 'equal' | 'items';
  /** 1-based number of this split among the order's splits. */
  part: number;
  /** Equal mode: how many parts. */
  parts?: number;
  /** Items mode: the lines this guest pays for. */
  lines?: BillSplitShareLineDto[];
  subtotal: number;
  /** Discount and points redeemed, together. */
  discount: number;
  serviceCharge: number;
  deliveryFee: number;
  /** Each tax component rounded on its own (CGST and SGST apart). */
  taxLines: BillSplitTaxLineDto[];
  taxAmount: number;
  /** What this split pays (send it as the payment `amount`). */
  total: number;
  /** This split completes the bill (it takes what is left). */
  final: boolean;
}

export class BillSplitStateLineDto {
  lineId: string;
  name: string;
  quantity: number;
  /** Units already paid by earlier by-item splits. */
  paidQuantity: number;
  unitAmount: number;
}

export class BillSplitStateDto {
  /** The mode earlier splits used; null before the first. */
  @ApiProperty({ enum: ['equal', 'items'], nullable: true })
  mode: 'equal' | 'items' | null;
  parts: number | null;
  /** Splits already paid. */
  paid: number;
  /** A plain payment is on the bill, so it can't be split any more. */
  blocked: boolean;
  lines: BillSplitStateLineDto[];
}

export class BillSplitPreviewResponseDto {
  state: BillSplitStateDto;
  share: BillSplitShareDto | null;
  /** Why the asked split can't be taken (an `ERROR_CODES` split code), else null. */
  @ApiProperty({
    enum: [
      'SPLIT_NOT_AVAILABLE',
      'SPLIT_MODE_MISMATCH',
      'SPLIT_ALREADY_PAID',
      'SPLIT_LINES_INVALID',
      'SPLIT_BALANCE_MISMATCH',
    ],
    nullable: true,
  })
  refusal:
    | 'SPLIT_NOT_AVAILABLE'
    | 'SPLIT_MODE_MISMATCH'
    | 'SPLIT_ALREADY_PAID'
    | 'SPLIT_LINES_INVALID'
    | 'SPLIT_BALANCE_MISMATCH'
    | null;
}
