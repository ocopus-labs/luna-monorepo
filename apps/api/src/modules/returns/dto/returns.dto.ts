import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsUUID,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  RETURN_REFUND_METHODS,
  type ReturnRefundMethod,
} from 'src/lib/orders/returns';

/** One order line coming back. */
export class CreateReturnLineDto {
  /** The order line's id (`items[].id`). */
  @IsString()
  @MaxLength(64)
  orderLineId: string;

  /** Units coming back, at most what is left to return on the line. */
  @IsInt()
  @Min(1)
  @Max(10_000)
  qty: number;

  /**
   * Put the units back on the shelf ("Back to stock"). Off for damaged
   * goods: they are still returned and refunded, just not restocked. Lines
   * with no stock item are skipped.
   */
  @IsOptional()
  @IsBoolean()
  restock?: boolean;
}

/**
 * `POST …/returns` (ORD-4). The client says which lines and how many; the
 * server computes what they are worth from the order's stored pricing and
 * refunds that. There is no amount in the body.
 */
export class CreateReturnDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateReturnLineDto)
  lines: CreateReturnLineDto[];

  /**
   * Where the money goes: `original` (default) back to each payment's own
   * method; `cash` out of the drawer (a reason is required when part of the
   * bill wasn't paid in cash); `other` already handed back outside the app.
   * A bill paid through an online gateway can't take an `original` return
   * (422 `RETURN_GATEWAY_REFUND_UNSUPPORTED`).
   *
   * ORD-5 `exchange_credit`: no money goes back. The credit notes are issued
   * as for a refund, and the value becomes return credit on this return
   * (`salesReturn.creditBalance`; the credit id is `salesReturn.id`), spent
   * on a new sale with the `return_credit` payment method. A payment made
   * with return credit always comes back as credit (`original` does that;
   * `cash`/`other` reaching it is 422 `RETURN_CREDIT_REFUND_AS_CREDIT`).
   */
  @IsOptional()
  @IsIn(RETURN_REFUND_METHODS)
  refundMethod?: ReturnRefundMethod;

  /** Optional, at most 500 characters; emails and phone numbers are removed. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /**
   * Client-minted key (a UUID) for this one return, resent unchanged on every
   * retry: a retry returns the return already recorded
   * (`idempotentReplay: true`); the same key with another body is a 409
   * `IDEMPOTENCY_KEY_REUSED`.
   */
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/, {
    message: 'idempotencyKey may contain letters, digits and _ . : - only',
  })
  idempotencyKey: string;
}

/**
 * `POST …/returns/quote`: what these lines would be worth if returned now,
 * valued exactly as `POST …/returns` would (same pricing, same cap), with
 * nothing written. For the return sheet's preview; the return itself is
 * priced again under the order lock.
 */
export class QuoteReturnDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateReturnLineDto)
  lines: CreateReturnLineDto[];
}

/** Return settlements a list can be filtered by. */
export const RETURN_SETTLEMENTS = [
  'refund',
  'exchange_credit',
  'mixed',
  // RX-48: all of it went to the customer's store credit wallet.
  'store_credit',
] as const;

export class ListReturnsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  /** Only returns settled this way (money back, credit, or both). */
  @IsOptional()
  @IsIn(RETURN_SETTLEMENTS)
  settlement?: (typeof RETURN_SETTLEMENTS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

// ── Responses (OpenAPI only) ─────────────────────────────────────────────

export class ReturnableLineDto {
  orderLineId: string;
  name: string;
  menuItemId: string | null;
  /** CAT-9: the variant the line sold; absent = none. */
  variantId?: string;
  /** CAT-9: the variant as sold (`M / Navy`); the name already carries it. */
  variantLabel?: string;
  /** Units on the line. */
  quantity: number;
  /** Units returned so far. */
  returnedQty: number;
  /** Units that can still come back. */
  returnableQty: number;
  /** The rate the line was charged at, percent. */
  taxRate: number;
  /** The whole line as sold: taxable value, tax and value. */
  taxableValue: number;
  taxValue: number;
  totalValue: number;
  /** What returning everything still returnable is worth. */
  returnableValue: number;
}

export class ReturnablePaymentDto {
  paymentId: string;
  method: string;
  /** Money this payment still holds towards the bill. */
  refundable: number;
}

export class ReturnableOrderResponseDto {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string | null;
  invoicedAt: Date | null;
  paymentStatus: string;
  currency: string;
  /** Whether a return can be made at all (paid, not cancelled, not an app order). */
  returnable: boolean;
  /** RX-48: the bill has a customer (a return to store credit is possible). */
  hasCustomer: boolean;
  lines: ReturnableLineDto[];
  payments: ReturnablePaymentDto[];
  /** Σ payments' `refundable`. */
  refundable: number;
}

export class SalesReturnLineDto {
  id: string;
  orderLineId: string;
  menuItemId: string | null;
  /** CAT-9: the variant the line sold; absent = none. */
  variantId?: string;
  name: string;
  quantity: number;
  lineQuantity: number;
  /** Decimals as strings, e.g. "95.24". */
  taxRate: string;
  taxableValue: string;
  taxValue: string;
  totalValue: string;
  restock: boolean;
  /** CQ-16: the line's HSN/SAC as invoiced (its own, else the type's default). */
  hsn?: string;
}

export class SalesReturnRefundDto {
  refundId: string;
  paymentId: string;
  amount: number;
  method: string;
  /** The GST credit note (`INV2627/C000012`), when the order was invoiced. */
  creditNoteNumber: string | null;
  creditNoteFinancialYear: string | null;
}

/** CQ-16: the bill's customer on the credit note: name and last four phone digits. */
export class SalesReturnCustomerDto {
  name: string;
  phoneLast4?: string;
}

export class SalesReturnDto {
  id: string;
  businessId: string;
  orderId: string;
  /** The bill's order number and tax invoice number, for lists. */
  orderNumber?: string | null;
  invoiceNumber?: string | null;
  /** CQ-16: the bill's customer, printed on the credit note; absent when none. */
  customer?: SalesReturnCustomerDto;
  settlement: string;
  currency: string;
  taxableValue: string;
  taxValue: string;
  totalValue: string;
  refundIds: string[];
  /** ORD-5: return credit issued (decimal string), null when none. */
  creditAmount: string | null;
  /** ORD-5: return credit still unspent (decimal string), null when none. */
  creditBalance: string | null;
  /** ORD-5: when the credit expires; null = never (the default). */
  creditExpiresAt: Date | null;
  reason: string | null;
  createdBy: string;
  createdAt: Date;
  lines: SalesReturnLineDto[];
  refunds: SalesReturnRefundDto[];
}

export class ReturnDrawerWarningDto {
  code: 'CASH_NOT_IN_DRAWER';
  message: string;
}

export class ReturnRefundWarningDto {
  code: 'REFUND_CASH_FOR_NON_CASH';
  message: string;
  paidBy: string;
}

export class CreateReturnResponseDto {
  salesReturn: SalesReturnDto;
  /** Order payment status after the return (`partially_refunded`, `refunded`). */
  orderPaymentStatus: string;
  drawerRecorded?: boolean;
  drawerWarning?: ReturnDrawerWarningDto;
  /** A non-cash payment was handed back in cash (`REFUND_CASH_FOR_NON_CASH`). */
  refundWarning?: ReturnRefundWarningDto;
  /**
   * RX-48: everything that went to a store credit wallet: a return settled
   * `store_credit`, and wallet payments given back to the wallet they were
   * spent from (which may not be the bill's customer's).
   */
  walletAmount?: number;
  /**
   * CH-FX3: the part of `walletAmount` this return credited to the bill's
   * customer's wallet as its own line (restored wallet payments are not in
   * it). Sent together with `walletBalanceAfter`; show the two together.
   */
  walletCreditedAmount?: number;
  /** RX-48: the bill's customer's wallet balance after this return credited it. */
  walletBalanceAfter?: number;
  idempotentReplay?: boolean;
}

export class ReturnQuoteLineDto {
  orderLineId: string;
  name: string;
  qty: number;
  taxableValue: number;
  taxValue: number;
  totalValue: number;
}

/** `POST …/returns/quote`: the server's value for the lines, nothing written. */
export class ReturnQuoteResponseDto {
  orderId: string;
  currency: string;
  lines: ReturnQuoteLineDto[];
  taxableValue: number;
  taxValue: number;
  totalValue: number;
}

export class SalesReturnListResponseDto {
  returns: SalesReturnDto[];
}

export class ReturnCreditRedemptionDto {
  paymentId: string;
  orderId: string;
  amount: number;
  /** The credit's balance after this spend. */
  balanceAfter: number;
  createdAt: Date;
}

/** ORD-5: `GET …/returns/credits/:creditId`, for the till's Exchange chip. */
export class ReturnCreditResponseDto {
  /** The exchange return's id: what a `return_credit` payment names. */
  creditId: string;
  /** The bill the goods came back from. */
  orderId: string;
  currency: string;
  creditAmount: number;
  creditBalance: number;
  /** Null = never expires (the default). */
  expiresAt: Date | null;
  /** Has a balance and hasn't expired. */
  usable: boolean;
  /** Earlier spends; empty for STAFF (MANAGER+ and ACCOUNTANT see them). */
  redemptions: ReturnCreditRedemptionDto[];
  /**
   * CQ-14: the customer the credit's bill names (it pays only for that
   * customer's sale); null = a bearer slip.
   */
  customerId?: string | null;
}

// ── CQ-14: find the bill, a customer's credits ───────────────────────────

/**
 * `POST …/returns/find` (CQ-14): the bills a return can start from, found
 * by the customer's phone (through the blind index), a customer id or an
 * item's barcode. A POST so a phone never lands in a URL or access log (D9).
 * At least one of `phone`, `customerId`, `barcode`; together they narrow.
 * Created within `from`..`to` (ISO instants; the last 90 days by default,
 * at most 366 days).
 */
export class FindReturnBillsQueryDto {
  @IsOptional()
  @IsString()
  @Length(6, 24)
  phone?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** A variant's or an item's barcode, as scanned. */
  @IsOptional()
  @IsString()
  @Length(1, 64)
  @Matches(/^[\x21-\x7e]+$/)
  barcode?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  offset?: number;
}

/** One bill a return can start from (per-bill figures only). */
export class ReturnBillDto {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string | null;
  createdAt: Date;
  currency: string;
  paymentStatus: string;
  /** The bill's total as charged. */
  total: number;
  /** Units sold on the bill. */
  itemCount: number;
  /** The first few line names, to tell bills apart. */
  itemNames: string[];
  hasCustomer: boolean;
}

export class FindReturnBillsResponseDto {
  bills: ReturnBillDto[];
  /** Another page follows (`offset` + `limit`). */
  hasMore: boolean;
  /** The window searched. */
  from?: Date;
  to?: Date;
}

/** `GET …/returns/credits?customerId=` (CQ-14). */
export class CustomerReturnCreditsQueryDto {
  @IsUUID()
  customerId: string;
}

/** An exchange credit a customer holds, for the pay screen. */
export class CustomerReturnCreditDto {
  creditId: string;
  /** The bill the goods came back from. */
  orderId: string;
  orderNumber: string;
  invoiceNumber: string | null;
  currency: string;
  creditAmount: number;
  creditBalance: number;
  expiresAt: Date | null;
  usable: boolean;
  createdAt: Date;
}

export class CustomerReturnCreditsResponseDto {
  credits: CustomerReturnCreditDto[];
  /** More than these 20: the rest are used by scanning the slip. */
  hasMore: boolean;
}
