import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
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
  CUSTOMER_RECEIPT_CASH_DESTINATIONS,
  CUSTOMER_RECEIPT_METHODS,
  CUSTOMER_RECEIPT_STATUSES,
  PAYABLE_AGEING_BUCKETS,
  type CustomerReceiptCashDestination,
  type CustomerReceiptMethod,
  type CustomerReceiptStatus,
} from '@ocopus/domain';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_.:-]+$/;

// ── Requests ───────────────────────────────────────────────────────────

/** RX-31: a customer's credit terms. `creditLimit` null turns credit off. */
export class UpdateCustomerCreditDto {
  /** Most the customer may owe on account; null = no credit (on account refused). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000) // CUSTOMER_CREDIT_LIMIT_MAX (a literal so the OpenAPI plugin documents it)
  creditLimit?: number | null;

  /** Days after a bill is put on account that it falls due (0–365). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365) // CUSTOMER_CREDIT_DAYS_MAX
  creditDays?: number;
}

/** Till check: does `amount` fit this customer's credit? */
export class CustomerCreditCheckQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999999.99)
  amount?: number;
}

export class ReceiptAllocationInputDto {
  /** The on-account bill (order id), or `opening` for the opening balance (RX-45). */
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99_999_999.99)
  amount: number;
}

export class CreateCustomerReceiptDto {
  @IsString()
  @MaxLength(64)
  customerId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99_999_999.99)
  amount: number;

  @IsIn(CUSTOMER_RECEIPT_METHODS)
  method: CustomerReceiptMethod;

  /** Cash only: the till's open drawer or cash in hand (default `cash_in_hand`). */
  @IsOptional()
  @IsIn(CUSTOMER_RECEIPT_CASH_DESTINATIONS)
  receivedInto?: CustomerReceiptCashDestination;

  /**
   * UTR, UPI ref or cheque number (required for a cheque): letters, digits,
   * `/` and `-` only, so a payer's UPI id or email can't be stored here.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9/-]*$/)
  reference?: string;

  /** Business date the money came; default today, never in the future. */
  @IsOptional()
  @Matches(DATE)
  receivedOn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** Named bills; leave out to allocate oldest due first. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReceiptAllocationInputDto)
  allocations?: ReceiptAllocationInputDto[];

  /**
   * Client-minted key (a UUID), resent unchanged on every retry: a retry
   * returns the receipt the first request recorded, never a second one.
   */
  @IsString()
  @Length(8, 100)
  @Matches(KEY)
  idempotencyKey: string;
}

export class ApplyCustomerReceiptDto {
  /** Named bills; leave out to apply oldest due first. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReceiptAllocationInputDto)
  allocations?: ReceiptAllocationInputDto[];

  @IsString()
  @Length(8, 100)
  @Matches(KEY)
  idempotencyKey: string;
}

export const RECEIVABLE_FILTERS = [
  'all',
  'owing',
  'overdue',
  'credit',
  // RX-69: due a dues reminder (late past the schedule's days, not reminded this week).
  'remind',
] as const;
export type ReceivableFilter = (typeof RECEIVABLE_FILTERS)[number];

export class ReceivablesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(RECEIVABLE_FILTERS)
  filter?: ReceivableFilter;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  offset?: number;
}

export class ReceivableStatementQueryDto {
  @IsOptional()
  @Matches(DATE)
  from?: string;

  @IsOptional()
  @Matches(DATE)
  to?: string;
}

/** QA ACC-5: email a customer's statement (PDF attached). */
export class EmailCustomerStatementDto {
  /** Another address than the customer's on file. */
  @IsOptional()
  @IsEmail()
  @MaxLength(200)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;

  @IsOptional()
  @Matches(DATE)
  from?: string;

  @IsOptional()
  @Matches(DATE)
  to?: string;
}

/**
 * RX-31b: void a receipt entered by mistake. The reason is kept on the
 * receipt (scrubbed of contact details) and never in the audit row.
 */
export class VoidCustomerReceiptDto {
  @IsString()
  @MaxLength(500) // CUSTOMER_RECEIPT_VOID_REASON_MAX (a literal for the OpenAPI spec)
  reason: string;
}

export class CustomerReceiptListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  customerId?: string;

  /** RX-31b: received on or after this business date. */
  @IsOptional()
  @Matches(DATE)
  from?: string;

  /** RX-31b: received on or before this business date. */
  @IsOptional()
  @Matches(DATE)
  to?: string;

  /** RX-31b: one method. */
  @IsOptional()
  @IsIn(CUSTOMER_RECEIPT_METHODS)
  method?: CustomerReceiptMethod;

  /** RX-31b: `active` (not voided) or `voided`; omit for both. */
  @IsOptional()
  @IsIn(CUSTOMER_RECEIPT_STATUSES)
  status?: CustomerReceiptStatus;

  /** RX-31b: only receipts with an advance left (unallocated, not voided). */
  @IsOptional()
  @IsIn(['1', 'true'])
  advance?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  offset?: number;
}

// ── Responses ──────────────────────────────────────────────────────────

/** Amounts are 2-dp strings in the business currency. */
export class ReceivableAgeingDto {
  not_due: string;
  d0_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
}

export class CustomerCreditTermsDto {
  /** Null = no credit. */
  creditLimit: string | null;
  creditDays: number;
}

export class CustomerReceivableDto {
  customerId: string;
  /** The customer's name (never phone, email or address). */
  name: string;
  currency: string;
  creditLimit: string | null;
  creditDays: number;
  /** Room left under the limit (null without credit). */
  available: string | null;
  charged: string;
  refunded: string;
  received: string;
  /** charged − refunded − received. */
  balance: string;
  open: string;
  credit: string;
  overdue: string;
  oldestDue: string | null;
  ageing: ReceivableAgeingDto;
  /** RX-69: when the last dues reminder went (ISO), or null. */
  lastRemindedAt: string | null;
  /** RX-69: late past the schedule's days and not reminded in a week. */
  remindDue: boolean;
}

export class ReceivableTotalsDto {
  currency: string;
  customers: number;
  balance: string;
  open: string;
  credit: string;
  overdue: string;
  ageing: ReceivableAgeingDto;
}

export class ReceivablesResponseDto {
  customers: CustomerReceivableDto[];
  total: number;
  /** One row (the business currency), or none when nobody owes. */
  totals: ReceivableTotalsDto[];
  asOf: string;
}

export class ReceivableOpenInvoiceDto {
  /** The order id, or `opening` for the customer's opening balance (RX-45). */
  orderId: string;
  /** RX-45: `opening` for the opening balance (no order to open). */
  kind: 'invoice' | 'opening';
  /** Invoice number, else the order number. */
  label: string;
  docDate: string;
  dueDate: string;
  charged: string;
  refunded: string;
  allocated: string;
  outstanding: string;
  daysPastDue: number;
  bucket: (typeof PAYABLE_AGEING_BUCKETS)[number];
}

export class ReceivableAdvanceDto {
  receiptId: string;
  receiptNumber: string;
  receivedOn: string;
  amount: string;
  unallocated: string;
}

export class CustomerReceivableDetailDto {
  receivable: CustomerReceivableDto;
  openInvoices: ReceivableOpenInvoiceDto[];
  advances: ReceivableAdvanceDto[];
  asOf: string;
}

export class CustomerCreditCheckDto {
  /** The customer has a credit limit and is active. */
  enabled: boolean;
  /** `amount` fits under the limit (true when no amount was asked). */
  fits: boolean;
  /** Room left: MANAGER+ and ACCOUNTANT only (null for STAFF). */
  available: string | null;
}

export class CustomerCreditResponseDto {
  credit: CustomerCreditTermsDto;
}

export class ReceivableStatementRowDto {
  /** RX-45: `opening` = the customer's opening balance from the old system. */
  kind: 'opening' | 'invoice' | 'credit_note' | 'receipt';
  date: string;
  id: string;
  reference: string;
  debit: string;
  credit: string;
  balance: string;
}

export class ReceivableStatementCustomerDto {
  id: string;
  name: string;
  /** Decrypted for this response only (a registered buyer's GSTIN). */
  gstin: string | null;
}

export class ReceivableStatementDto {
  customer: ReceivableStatementCustomerDto;
  currency: string;
  from: string | null;
  to: string;
  broughtForward: string;
  rows: ReceivableStatementRowDto[];
  totalDebit: string;
  totalCredit: string;
  closing: string;
}

export class CustomerStatementEmailResponseDto {
  message: string;
  /** Masked. */
  sentTo: string;
}

export class CustomerReceiptAllocationDto {
  id: string;
  /** Null when it paid the customer's opening balance (RX-45). */
  orderId: string | null;
  label: string;
  amount: string;
  createdAt: string;
}

export class CustomerReceiptDto {
  id: string;
  receiptNumber: string;
  customerId: string;
  customerName: string;
  receivedOn: string;
  method: CustomerReceiptMethod;
  receivedInto: CustomerReceiptCashDestination | null;
  reference: string | null;
  amount: string;
  allocatedAmount: string;
  unallocatedAmount: string;
  currency: string;
  note: string | null;
  /**
   * As recorded. On a voided receipt these allocations no longer count: the
   * bills (and the opening balance) owe their amounts again.
   */
  allocations: CustomerReceiptAllocationDto[];
  createdAt: string;
  /** RX-31b: `voided` once voided (the row stays). */
  status: CustomerReceiptStatus;
  voidedAt: string | null;
  /** The voiding staff member's display name (looked up, never copied). */
  voidedByName: string | null;
  voidReason: string | null;
}

export class CustomerReceiptResponseDto {
  receipt: CustomerReceiptDto;
  idempotentReplay?: boolean;
}

/**
 * UI-4c: what the receipts matching the filters add up to per method and
 * currency (the "How customers paid" mix). Voided receipts are left out;
 * never summed across currencies; biggest first.
 */
export class CustomerReceiptMethodTotalDto {
  method: CustomerReceiptMethod;
  currency: string;
  count: number;
  amount: string;
}

export class CustomerReceiptListResponseDto {
  receipts: CustomerReceiptDto[];
  total: number;
  /** UI-4c: the matching receipts (all pages, not voided) per method and currency. */
  byMethod: CustomerReceiptMethodTotalDto[];
}
