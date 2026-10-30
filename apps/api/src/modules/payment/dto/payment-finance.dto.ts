import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import {
  ORDER_PAYMENT_METHODS,
  PAYMENT_LIST_SCOPES,
  PAYMENT_STATUSES,
  type OrderPaymentMethod,
  type PaymentListScope,
  type PaymentRowStatus,
  type RefundStatus,
} from '@ocopus/domain';

/**
 * Finance reads on payments (PRD 13 §5.1, BE-FIN-04/-05/-10/-16/-22/-25).
 * Dates are calendar dates (`YYYY-MM-DD`) in the business timezone, both
 * inclusive; the server resolves them with `parseFinanceRange`.
 */

// The regex is written inline in each @Matches (not a shared constant) so the
// OpenAPI plugin documents it as the param's `pattern`.

export class PaymentListQueryDto {
  @IsOptional()
  @IsIn(ORDER_PAYMENT_METHODS)
  method?: OrderPaymentMethod;

  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentRowStatus;

  /** First day, inclusive (`YYYY-MM-DD`, business timezone). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'from must be a YYYY-MM-DD date',
  })
  from?: string;

  /** Last day, inclusive (`YYYY-MM-DD`, business timezone). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'to must be a YYYY-MM-DD date',
  })
  to?: string;

  /**
   * `own_shift`: only the caller's payments since their clock-in (else the
   * business day), customer details masked. Required for STAFF (D12); other
   * roles may use it too. Ignores `from`/`to`.
   */
  @IsOptional()
  @IsIn(PAYMENT_LIST_SCOPES)
  scope?: PaymentListScope;

  /** Page size, 1–100 (default 20; 0 or less reads as 1). */
  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class PaymentSummaryQueryDto {
  /** First day, inclusive (`YYYY-MM-DD`). Sent with `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'from must be a YYYY-MM-DD date',
  })
  from?: string;

  /** Last day, inclusive (`YYYY-MM-DD`). Sent with `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'to must be a YYYY-MM-DD date',
  })
  to?: string;

  /** Legacy: one business day (`YYYY-MM-DD`). Ignored when `from`/`to` are sent. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date must be a YYYY-MM-DD date',
  })
  date?: string;

  /** Legacy rolling windows; the web app sends `from`/`to` (D14). */
  @IsOptional()
  @IsIn(['today', 'yesterday', 'week', 'month', 'quarter', 'year'])
  period?: 'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year';
}

export class PaymentExportQueryDto {
  @IsOptional()
  @IsIn(ORDER_PAYMENT_METHODS)
  method?: OrderPaymentMethod;

  @IsOptional()
  @IsIn(PAYMENT_STATUSES)
  status?: PaymentRowStatus;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'from must be a YYYY-MM-DD date',
  })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'to must be a YYYY-MM-DD date',
  })
  to?: string;

  /** Legacy alias of `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate?: string;

  /** Legacy alias of `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate?: string;
}

/** `limit` / `offset` paging, both optional (strings on the wire, clamped). */
export class FinancePageQueryDto {
  /** Page size, 1–100 (default 20; 0 or less reads as 1). */
  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class PaymentActorDto {
  id: string;
  name: string | null;
}

/**
 * One payment in a finance list. Amounts are numbers in major units of
 * `currency`; the refund figures come from the `Refund` rows (BE-FIN-25),
 * so clients never derive them.
 */
export class PaymentListRowDto {
  id: string;
  orderId: string;
  orderNumber: string;
  paymentNumber: string;
  amount: number;
  /** QA P0-5: the tip on top of `amount` (0 when none). */
  tipAmount: number;
  currency: string;
  method: string;
  status: PaymentRowStatus;
  /** A customer's "I paid" report awaiting staff confirmation. */
  selfReport: boolean;
  gateway: string | null;
  gatewayPaymentId: string | null;
  transactionReference: string | null;
  /** Masked (initials) in the `own_shift` scope. */
  customerName: string | null;
  processedBy: PaymentActorDto | null;
  processedAt: Date | null;
  createdAt: Date;
  /** UI-4d: the order's number for the day ("23"), what staff call it; null on older orders. */
  dailyNumber: number | null;
  /** UI-4d: the order's tax invoice (`INV2627/000123`), once invoiced. */
  invoiceNumber: string | null;
  /** UI-4d: OFF-06 check state (`unverified`, `verified`, `disputed`, `manual`); null for an online payment. */
  verification: string | null;
  /** Completed refunds. */
  refundedAmount: number;
  /** Gateway refunds still pending; while > 0 nothing else may be refunded (D4). */
  pendingRefundAmount: number;
  /** What a refund may still return: 0 unless the payment holds money. */
  refundableAmount: number;
}

export class PaymentListWindowDto {
  start: Date;
  /** Null when the window is open-ended (a shift still running). */
  end: Date | null;
  source: 'shift' | 'business_day';
}

export class PaymentStatusCountsDto {
  all: number;
  pending: number;
  completed: number;
  failed: number;
  refunded: number;
  partially_refunded: number;
  cancelled: number;
}

export class PaymentListResponseDto {
  payments: PaymentListRowDto[];
  total: number;
  /** Counts per status for the same filters, ignoring `status` (the tabs). */
  counts: PaymentStatusCountsDto;
  currency: string;
  scope?: PaymentListScope;
  /** Set for `scope=own_shift`. */
  window?: PaymentListWindowDto;
}

export class PaymentMethodSummaryDto {
  /** Payments taken by this method in the period (money received). */
  count: number;
  gross: number;
  /** Completed refunds made in the period by this method. */
  refunds: number;
  net: number;
  /** Alias of `net`, kept for one release. */
  amount: number;
  /**
   * QA P0-5: tips added on top of this method's payments (not in gross or
   * net: no sale, no GST). A card terminal batch is `gross + tips`.
   */
  tips: number;
}

export class PaymentSummaryByMethodDto {
  cash: PaymentMethodSummaryDto;
  card: PaymentMethodSummaryDto;
  upi: PaymentMethodSummaryDto;
  net_banking: PaymentMethodSummaryDto;
  wallet: PaymentMethodSummaryDto;
  razorpay: PaymentMethodSummaryDto;
  stripe: PaymentMethodSummaryDto;
  /** Includes methods the API doesn't recognise (legacy `dodo`, raw gateway names). */
  other: PaymentMethodSummaryDto;
}

/** RX-31: bills put on account in the period (a receivable, not money). */
export class PaymentSummaryReceivableDto {
  /** `on_account` payments taken in the period. */
  count: number;
  /** Their amount (put on customers' accounts). */
  onAccount: number;
  /** Refunds back onto the account made in the period. */
  refunds: number;
  /** onAccount − refunds. */
  net: number;
}

/** UI-4d: money received through one order channel by one method. */
export class PaymentChannelFlowDto {
  /** `counter`, `dine_in`, `takeaway`, `delivery`, `table_qr`, `online`, `apps`, `appointment`, `service` or `other`. */
  channel: string;
  method: string;
  count: number;
  /** Money received (the `gross` rule), major units of `currency`. */
  amount: number;
  /** Of `amount`: UPI taken offline that nobody has checked yet. */
  toVerify: number;
}

/** UI-4d: UPI taken offline in the period, still to check (part of gross). */
export class PaymentToVerifyDto {
  count: number;
  amount: number;
}

/**
 * Cash-basis summary (BE-FIN-10, D2): sales taken in the period, refunds made
 * in the period (on the day they were made), net = gross − refunds, which can
 * be negative on a quiet day.
 */
export class PaymentSummaryDto {
  /** Only payments in `currency` (the business's) are counted. */
  from: string;
  to: string;
  timeZone: string;
  currency: string;
  asOf: string;
  grossAmount: number;
  refundedAmount: number;
  netAmount: number;
  /**
   * QA P0-5: tips taken with the period's payments; never in gross or net.
   * Sums `payments.tip_amount`: tips on payments recorded before that column
   * existed (kept only in their receipt) are not included.
   */
  tipsAmount: number;
  /** Payments that took money in the period (completed, partly or fully refunded since). */
  settledCount: number;
  refundCount: number;
  /** Customer self-reports awaiting confirmation; not counted in gross. */
  pendingSelfReportAmount: number;
  pendingSelfReportCount: number;
  /** Gateway refunds whose outcome is still unknown, as of now (any start day). */
  pendingRefundAmount: number;
  failedCount: number;
  byMethod: PaymentSummaryByMethodDto;
  /** RX-31: on account in the period; never in gross, net or `byMethod`. */
  receivable: PaymentSummaryReceivableDto;
  /** UI-4d: money received by order channel × method, biggest first (never disputed UPI). */
  byChannel: PaymentChannelFlowDto[];
  /** UI-4d: of `grossAmount`, UPI taken offline still to verify. */
  toVerify: PaymentToVerifyDto;
  /** Aliases kept for one release: `totalAmount` = net, `totalPayments` = settledCount, `pendingAmount` = pendingSelfReportAmount. */
  totalAmount: number;
  totalPayments: number;
  pendingAmount: number;
}

export class PaymentSummaryResponseDto {
  summary: PaymentSummaryDto;
}

export class PaymentRefundRowDto {
  id: string;
  paymentId: string;
  amount: number;
  reason: string;
  method: string;
  status: RefundStatus;
  gateway: string | null;
  failureReason: string | null;
  /** User id of who refunded. */
  refundedBy: string;
  refundedByName: string | null;
  refundedAt: Date;
  createdAt: Date;
  /**
   * GST credit-note number (`INV2627/C000012`); null when the order had no
   * tax invoice, the refund reversed nothing on it, or it is not completed.
   */
  creditNoteNumber: string | null;
  /** The tax invoice the credit note is against; null without a credit note. */
  invoiceNumber: string | null;
}

export class PaymentRefundListResponseDto {
  refunds: PaymentRefundRowDto[];
  total: number;
  currency: string;
}
