import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  MAX_PURCHASE_ORDER_LINES,
  VENDOR_PAYMENT_MAX_AMOUNT,
  VENDOR_PAYMENT_METHODS,
  VENDOR_PAYMENT_SOURCES,
  VENDOR_PAYMENT_TARGETS,
  type PayableAgeingBucket,
  type VendorPaymentMethod,
  type VendorPaymentSource,
  type VendorPaymentTarget,
} from '@ocopus/domain';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** RX-07b: a payment stands (`active`) or was voided. */
export const VENDOR_PAYMENT_STATUSES = ['active', 'voided'] as const;
export type VendorPaymentStatus = (typeof VENDOR_PAYMENT_STATUSES)[number];

/**
 * One part of a vendor payment (RX-07): a posted bill of the supplier or
 * their opening payable, and how much of the payment goes to it. The server
 * checks it against what the bill still owes under the bill's row lock.
 */
export class VendorPaymentAllocationInputDto {
  @IsIn(VENDOR_PAYMENT_TARGETS)
  target: VendorPaymentTarget;

  /** The posted bill (target `bill`). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  billId?: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(VENDOR_PAYMENT_MAX_AMOUNT)
  @Type(() => Number)
  amount: number;
}

/**
 * A payment to a supplier (RX-07). Without `allocations` the server pays the
 * oldest due first (the opening payable and posted bills); an empty list
 * keeps it all as an advance. Every amount is checked by the server.
 */
export class CreateVendorPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  supplierId: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(VENDOR_PAYMENT_MAX_AMOUNT)
  @Type(() => Number)
  amount: number;

  @IsIn(VENDOR_PAYMENT_METHODS)
  method: VendorPaymentMethod;

  /** Cash: `cash_in_hand` (default) or `cash_drawer`; the rest: `bank`. */
  @IsOptional()
  @IsIn(VENDOR_PAYMENT_SOURCES)
  paidFrom?: VendorPaymentSource;

  /** UTR, UPI reference or cheque number (required for a cheque). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  reference?: string;

  /** The business date it was paid (default today; never later). */
  @IsOptional()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  paidOn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** Omit: oldest due first. `[]`: all of it stays an advance. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => VendorPaymentAllocationInputDto)
  allocations?: VendorPaymentAllocationInputDto[];

  /** A retry with the same key returns the first payment. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

/** Apply what is left of a payment (its advance) to bills (RX-07). */
export class ApplyVendorPaymentDto {
  /** Omit: oldest due first. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => VendorPaymentAllocationInputDto)
  allocations?: VendorPaymentAllocationInputDto[];

  /** A retry with the same key applies once. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

/**
 * Void a payment entered by mistake (RX-07b). The reason is kept on the
 * payment and in the audit row.
 */
export class VoidVendorPaymentDto {
  @IsString()
  @MaxLength(500) // VENDOR_PAYMENT_VOID_REASON_MAX (a literal for the OpenAPI spec)
  reason: string;
}

export class VendorPaymentListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierId?: string;

  @IsOptional()
  @IsIn(VENDOR_PAYMENT_METHODS)
  method?: string;

  /** Payment number (`VP-0003`), reference or supplier name (contains). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Only payments with an advance left. */
  @IsOptional()
  @IsIn(['1', 'true'])
  advance?: string;

  /** `active` (not voided) or `voided`; omit for both. */
  @IsOptional()
  @IsIn(VENDOR_PAYMENT_STATUSES)
  status?: VendorPaymentStatus;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export const PAYABLE_FILTERS = ['all', 'owing', 'overdue', 'credit'] as const;
export type PayableFilter = (typeof PAYABLE_FILTERS)[number];

export class PayablesQueryDto {
  /** Supplier name or code (contains). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** `owing` (balance above zero), `overdue`, `credit` (below zero). */
  @IsOptional()
  @IsIn(PAYABLE_FILTERS)
  filter?: PayableFilter;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class SupplierStatementQueryDto {
  @IsOptional()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  from?: string;

  @IsOptional()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  to?: string;
}

export class EmailSupplierStatementDto {
  /** Another address than the supplier's on file. */
  @IsOptional()
  @IsEmail()
  @MaxLength(200)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;

  @IsOptional()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  from?: string;

  @IsOptional()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  to?: string;
}

// ── Responses ──────────────────────────────────────────────────────────

export class VendorPaymentSupplierDto {
  id: string;
  name: string;
}

export class VendorPaymentAllocationDto {
  id: string;
  target: VendorPaymentTarget;
  billId: string | null;
  /** `PB-0001`. */
  billNumber: string | null;
  supplierInvoiceNo: string | null;
  amount: string;
  createdAt: string;
}

export class VendorPaymentDto {
  id: string;
  /** `VP-0001`. */
  paymentNumber: string;
  supplier: VendorPaymentSupplierDto;
  /** `YYYY-MM-DD`. */
  paidOn: string;
  method: VendorPaymentMethod;
  paidFrom: VendorPaymentSource;
  reference: string | null;
  amount: string;
  allocatedAmount: string;
  /** The advance left to apply. */
  unallocatedAmount: string;
  currency: string;
  note: string | null;
  /**
   * As recorded. On a voided payment these allocations no longer count: the
   * bills owe their amounts again.
   */
  allocations: VendorPaymentAllocationDto[];
  createdByName: string | null;
  createdAt: string;
  /** RX-07b: `voided` once voided (the row stays). */
  status: VendorPaymentStatus;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export class VendorPaymentListResponseDto {
  payments: VendorPaymentDto[];
  total: number;
}

export class VendorPaymentResponseDto {
  payment: VendorPaymentDto;
  idempotentReplay?: boolean;
}

/** Amounts by ageing bucket (days past the due date, business calendar). */
export class PayableAgeingDto {
  not_due: string;
  d0_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
}

export class PayableSupplierDto {
  id: string;
  name: string;
  code: string | null;
  creditDays: number | null;
  status: 'active' | 'inactive';
}

export class SupplierPayableDto {
  supplier: PayableSupplierDto;
  currency: string;
  /** Opening payable (negative: an advance paid before go-live). */
  opening: string;
  /** Σ posted bills. */
  billed: string;
  /** Σ debit notes. */
  returned: string;
  /** Σ payments. */
  paid: string;
  /** opening + billed − returned − paid (negative: the supplier owes us). */
  balance: string;
  /** What open bills and the opening still owe (Σ ageing). */
  open: string;
  /** Advances, debit notes without a bill, bills paid beyond their notes. */
  credit: string;
  overdue: string;
  oldestDue: string | null;
  ageing: PayableAgeingDto;
}

/** UI-4c: receipts received in one age band and not billed yet. */
export class PayableToBillAgeDto {
  receipts: number;
  value: string;
}

/**
 * UI-4c: goods received but not billed yet (RX-05 `billable` rule), at the
 * receipt price, in the business currency, with the receipts by days since
 * they arrived on the business calendar (0–6, 7–27, 28+).
 */
export class PayableToBillDto {
  currency: string;
  receipts: number;
  /** Suppliers those receipts are from. */
  suppliers: number;
  value: string;
  /** `YYYY-MM-DD` the oldest of them arrived (business calendar). */
  oldest: string | null;
  thisWeek: PayableToBillAgeDto;
  thisMonth: PayableToBillAgeDto;
  older: PayableToBillAgeDto;
}

export class PayableTotalsDto {
  currency: string;
  suppliers: number;
  /** UI-4c: of `suppliers`, those with something past due. */
  suppliersOverdue: number;
  balance: string;
  open: string;
  credit: string;
  overdue: string;
  ageing: PayableAgeingDto;
}

export class PayablesResponseDto {
  suppliers: SupplierPayableDto[];
  total: number;
  /** Over every matching supplier, one per currency. */
  totals: PayableTotalsDto[];
  /** Business date the ageing is as of. */
  asOf: string;
  /** UI-4c: the whole business's receipts still to bill (not narrowed by `q`/`filter`); null when none. */
  toBill: PayableToBillDto | null;
}

export class PayableOpenItemDto {
  target: VendorPaymentTarget;
  billId: string | null;
  billNumber: string | null;
  supplierInvoiceNo: string | null;
  docDate: string;
  dueDate: string;
  total: string;
  returned: string;
  paid: string;
  /** What it still owes (negative: debit notes after it was paid). */
  outstanding: string;
  daysPastDue: number;
  bucket: PayableAgeingBucket;
}

export class PayableAdvanceDto {
  paymentId: string;
  paymentNumber: string;
  paidOn: string;
  amount: string;
  unallocated: string;
}

export class SupplierPayableDetailDto {
  payable: SupplierPayableDto;
  /** Masked: the last 4 digits only (never the account on any document). */
  bankAccountLast4: string | null;
  openItems: PayableOpenItemDto[];
  advances: PayableAdvanceDto[];
  asOf: string;
  /** UI-4c: this supplier's receipts still to bill; null when none. */
  toBill: PayableToBillDto | null;
}

export class SupplierStatementRowDto {
  kind: 'opening' | 'bill' | 'debit_note' | 'payment';
  date: string;
  id: string | null;
  reference: string;
  /** Raised the payable (bills). */
  credit: string;
  /** Lowered it (debit notes, payments). */
  debit: string;
  balance: string;
}

export class SupplierStatementDto {
  supplier: VendorPaymentSupplierDto;
  currency: string;
  from: string | null;
  to: string;
  broughtForward: string;
  rows: SupplierStatementRowDto[];
  totalCredit: string;
  totalDebit: string;
  closing: string;
}

export class SupplierStatementEmailResponseDto {
  message: string;
  /** Masked. */
  sentTo: string;
}
