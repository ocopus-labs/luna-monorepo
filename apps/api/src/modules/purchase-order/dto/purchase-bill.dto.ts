import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
  ITC_USER_BLOCK_REASONS,
  MAX_PURCHASE_ORDER_LINES,
  PURCHASE_BILL_LINE_KINDS,
  PURCHASE_BILL_ROUND_OFF_MAX,
  PURCHASE_BILL_STATUSES,
  SUPPLIER_INVOICE_NO_MAX,
  type ItcBlockReason,
  type PurchaseBillLineKind,
  type PurchaseBillMatchStatus,
  type PurchaseBillStatus,
} from '@ocopus/domain';
import { DATE_KEY } from './create-purchase-order.dto';

/**
 * One line of a purchase bill (RX-05): goods against a receipt line
 * (`receiptLineId`, quantity in that line's unit, price per unit before GST)
 * or one receipt's freight and other charges (`receiptId`, `unitPrice` = the
 * charges billed). Amounts are recomputed by the server; nothing here is a
 * total.
 */
export class PurchaseBillLineInputDto {
  @IsIn(PURCHASE_BILL_LINE_KINDS)
  kind: PurchaseBillLineKind;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  receiptLineId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  receiptId?: string;

  /** Goods: billed quantity (3 dp). Ignored for charges. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  quantity?: number;

  /** Goods: price per unit before GST (4 dp). Charges: the charges billed. */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(9_999_999_999)
  @Type(() => Number)
  unitPrice: number;

  /** Default: the PO line's rate (charges: the bill's highest goods rate). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  @Type(() => Number)
  gstRate?: number;

  @IsOptional()
  @Matches(/^(\d{4}|\d{6}|\d{8})$/)
  hsnCode?: string;

  /** Default true. False needs `itcBlockReason`. */
  @IsOptional()
  @IsBoolean()
  itcEligible?: boolean;

  @IsOptional()
  @IsIn(ITC_USER_BLOCK_REASONS)
  itcBlockReason?: string;
}

/** A supplier invoice entered against goods receipts (RX-05). */
export class CreatePurchaseBillDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  supplierId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SUPPLIER_INVOICE_NO_MAX)
  supplierInvoiceNo: string;

  @Matches(DATE_KEY)
  supplierInvoiceDate: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => PurchaseBillLineInputDto)
  lines: PurchaseBillLineInputDto[];

  /** To the supplier's printed total, ±₹1. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-PURCHASE_BILL_ROUND_OFF_MAX)
  @Max(PURCHASE_BILL_ROUND_OFF_MAX)
  @Type(() => Number)
  roundOff?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** A retry with the same key returns the first bill. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

export class ReleasePurchaseBillDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}

export class CancelPurchaseBillDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PurchaseBillListQueryDto {
  @IsOptional()
  @IsIn(PURCHASE_BILL_STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierId?: string;

  /** Bill number, supplier invoice number or supplier name (contains). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class PurchaseBillBillableQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  supplierId: string;

  /** Only this receipt (Bill this GRN). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  receiptId?: string;
}

export class PurchaseRegisterQueryDto {
  /** Supplier invoice date from, `YYYY-MM-DD`. */
  @Matches(DATE_KEY)
  from: string;

  @Matches(DATE_KEY)
  to: string;

  /** posted (default), held, or all (held + posted). */
  @IsOptional()
  @IsIn(['posted', 'held', 'all'])
  status?: string;
}

// ── Responses ──────────────────────────────────────────────────────────

export class PurchaseBillLineDto {
  id: string | null;
  kind: PurchaseBillLineKind;
  receiptId: string;
  receiptLineId: string | null;
  /** `GRN-0001`. */
  grnNumber: string | null;
  inventoryItemId: string | null;
  description: string;
  hsnCode: string | null;
  unit: string | null;
  qty: string;
  unitPrice: string;
  taxableValue: string;
  gstRate: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  itcEligible: boolean;
  itcBlockReason: ItcBlockReason | null;
  /** The price matched against (PO price, or GRN price; charges: GRN charges). */
  refUnitPrice: string;
  grnUnitCost: string | null;
  matchedQty: string;
  grnValue: string;
  matchStatus: PurchaseBillMatchStatus;
  varianceAmount: string;
  revaluedAmount: string;
  varianceAccountAmount: string;
}

export class PurchaseBillDto {
  id: string;
  number: number;
  /** `PB-0001`. */
  billNumber: string;
  status: PurchaseBillStatus;
  matchStatus: 'matched' | 'mismatch';
  supplier: { id: string; name: string };
  supplierInvoiceNo: string;
  supplierInvoiceDate: string;
  financialYear: string;
  dueDate: string;
  creditDays: number;
  supplierGstin: string | null;
  supplierStateCode: string | null;
  placeOfSupply: string | null;
  supplyType: 'intra' | 'inter' | null;
  taxableAmount: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  roundOff: string;
  totalAmount: string;
  itcCgst: string;
  itcSgst: string;
  itcIgst: string;
  itcBlocked: string;
  grnValue: string;
  varianceAmount: string;
  revaluedAmount: string;
  varianceAccountAmount: string;
  note: string | null;
  createdBy: string;
  createdAt: string;
  postedAt: string | null;
  release: { by: string; note: string | null } | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** UI-4c: paid against it (vendor payment allocations). */
  paidAmount: string;
  /** UI-4c: debit notes raised against it. */
  returnedAmount: string;
  /**
   * UI-4c: what it still owes (total − returned − paid, RX-07 `billOutstanding`;
   * below zero = debit notes after it was paid); null unless posted.
   */
  outstanding: string | null;
  /** The receipts it bills, `GRN-0001`. */
  grnNumbers: string[];
  lines: PurchaseBillLineDto[];
}

export class PurchaseBillResponseDto {
  bill: PurchaseBillDto;
  /** A retry with the same idempotency key returned the first result. */
  idempotentReplay?: boolean;
}

export class PurchaseBillListResponseDto {
  bills: PurchaseBillDto[];
  total: number;
}

/** What a bill would be, without saving it (no number, nothing posted). */
export class PurchaseBillPreviewDto {
  matchStatus: 'matched' | 'mismatch';
  supplyType: 'intra' | 'inter' | null;
  financialYear: string;
  dueDate: string;
  taxableAmount: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  roundOff: string;
  totalAmount: string;
  itcCgst: string;
  itcSgst: string;
  itcIgst: string;
  itcBlocked: string;
  grnValue: string;
  varianceAmount: string;
  /** A held or posted bill already has this invoice number (would be 409). */
  duplicateOf: { id: string; billNumber: string } | null;
  lines: PurchaseBillLineDto[];
}

export class BillableReceiptLineDto {
  receiptLineId: string;
  inventoryItemId: string;
  name: string;
  description: string | null;
  unit: string;
  qty: string;
  billedQty: string;
  unbilledQty: string;
  grnUnitCost: string;
  refUnitPrice: string;
  gstRate: string | null;
  hsnCode: string | null;
}

export class BillableReceiptDto {
  receiptId: string;
  grnNumber: string;
  receivedAt: string;
  orderNumber: string | null;
  supplierInvoiceNo: string | null;
  supplierInvoiceDate: string | null;
  /** freight + other charges spread at GRN. */
  charges: string;
  chargesBilled: boolean;
  lines: BillableReceiptLineDto[];
}

export class PurchaseBillBillableResponseDto {
  receipts: BillableReceiptDto[];
}
