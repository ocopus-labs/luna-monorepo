import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  MAX_PURCHASE_ORDER_LINES,
  PURCHASE_RETURN_KINDS,
  PURCHASE_RETURN_REASONS,
  PURCHASE_RETURN_SOURCES,
  type PurchaseReturnKind,
  type PurchaseReturnReason,
  type PurchaseReturnSource,
} from '@ocopus/domain';

/**
 * One line of a purchase return (RX-06). Against a bill: `billLineId`,
 * `source` (`stock`, the default, or `damaged`) and a quantity in the bill
 * line's unit. Without a bill: `inventoryItemId` and a quantity in the
 * item's display unit. Amounts are computed by the server; nothing here is
 * a price or a total.
 */
export class PurchaseReturnLineInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  billLineId?: string;

  @IsOptional()
  @IsIn(PURCHASE_RETURN_SOURCES)
  source?: PurchaseReturnSource;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  inventoryItemId?: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  quantity: number;
}

/** Goods back to a supplier, with its debit note (RX-06). */
export class CreatePurchaseReturnDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  supplierId: string;

  /** The posted bill returned against; omit to return from stock without a bill. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  billId?: string;

  @IsIn(PURCHASE_RETURN_REASONS)
  reasonCode: PurchaseReturnReason;

  /** Required with `other` and for a return without a bill. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => PurchaseReturnLineInputDto)
  lines: PurchaseReturnLineInputDto[];

  /** A retry with the same key returns the first return. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

export class PurchaseReturnListQueryDto {
  @IsOptional()
  @IsIn(PURCHASE_RETURN_KINDS)
  kind?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  billId?: string;

  /** Debit note number, supplier name or the bill's invoice number (contains). */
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

export class PurchaseReturnReturnableQueryDto {
  /** A posted bill's lines. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  billId?: string;

  /** Or every posted bill line of one goods receipt. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  receiptId?: string;
}

// ── Responses ──────────────────────────────────────────────────────────

export class PurchaseReturnSupplierDto {
  id: string;
  name: string;
}

export class PurchaseReturnBillRefDto {
  id: string;
  /** `PB-0001`. */
  billNumber: string;
}

export class PurchaseReturnLineDto {
  id: string | null;
  source: PurchaseReturnSource;
  billLineId: string | null;
  receiptLineId: string | null;
  inventoryItemId: string;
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
  /** The bill claimed this line's input tax: its heads here are reversed. */
  itcReversed: boolean;
  stockValue: string;
  revaluationReversed: string;
  varianceAccountAmount: string;
}

export class PurchaseReturnDto {
  id: string;
  kind: PurchaseReturnKind;
  /** `INV2627/D000001`. */
  debitNoteNumber: string;
  debitNoteFinancialYear: string;
  debitNoteDate: string;
  reasonCode: PurchaseReturnReason;
  note: string | null;
  supplier: PurchaseReturnSupplierDto;
  bill: PurchaseReturnBillRefDto | null;
  againstInvoiceNo: string | null;
  againstInvoiceDate: string | null;
  supplierGstin: string | null;
  supplierStateCode: string | null;
  placeOfSupply: string | null;
  supplyType: 'intra' | 'inter' | null;
  taxableAmount: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  totalAmount: string;
  itcReversalCgst: string;
  itcReversalSgst: string;
  itcReversalIgst: string;
  stockValue: string;
  revaluationReversed: string;
  varianceAccountAmount: string;
  createdBy: string;
  createdAt: string;
  lines: PurchaseReturnLineDto[];
}

export class PurchaseReturnResponseDto {
  purchaseReturn: PurchaseReturnDto;
  /** A retry with the same idempotency key returned the first result. */
  idempotentReplay?: boolean;
}

export class PurchaseReturnListResponseDto {
  returns: PurchaseReturnDto[];
  total: number;
}

/** What the return would be, without saving it (no number, nothing moved). */
export class PurchaseReturnPreviewDto {
  kind: PurchaseReturnKind;
  supplyType: 'intra' | 'inter' | null;
  taxableAmount: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  totalAmount: string;
  itcReversalCgst: string;
  itcReversalSgst: string;
  itcReversalIgst: string;
  stockValue: string;
  revaluationReversed: string;
  varianceAccountAmount: string;
  lines: PurchaseReturnLineDto[];
}

/** A posted bill line and what it can still send back. */
export class ReturnableBillLineDto {
  billLineId: string;
  receiptId: string;
  receiptLineId: string;
  /** `GRN-0001`. */
  grnNumber: string;
  inventoryItemId: string;
  description: string;
  unit: string | null;
  qty: string;
  unitPrice: string;
  gstRate: string;
  itcEligible: boolean;
  returnedQty: string;
  /** Good goods that can still go back from stock. */
  returnableStock: string;
  /** Damaged pieces the bill charged for that can still go back. */
  returnableDamaged: string;
}

export class ReturnableBillDto {
  billId: string;
  billNumber: string;
  supplier: PurchaseReturnSupplierDto;
  supplierInvoiceNo: string;
  supplierInvoiceDate: string;
  supplyType: 'intra' | 'inter' | null;
  lines: ReturnableBillLineDto[];
}

export class PurchaseReturnReturnableResponseDto {
  bills: ReturnableBillDto[];
}
