import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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
  GOODS_RECEIPT_CHARGE_MAX,
  GOODS_RECEIPT_KINDS,
  LANDED_COST_BASES,
  MAX_PURCHASE_ORDER_LINES,
  SUPPLIER_INVOICE_NO_MAX,
  type LandedCostBasis,
} from '@ocopus/domain';
import { DATE_KEY } from './create-purchase-order.dto';

/**
 * One line of a direct goods receipt (RX-04): a stock item, or a catalog
 * product + variant resolved to the outlet's stock item through its stock
 * link (as a PO line is). Quantity and price in `unit` (default: the item's
 * purchase unit, else its display unit).
 */
export class DirectReceiptLineDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  inventoryItemId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  catalogItemId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  variantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  unit?: string;

  /** Good quantity received, in `unit` (3 dp). 0 only with damaged > 0. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  quantity: number;

  /** Price per `unit` before GST, as the supplier billed it. */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(10_000_000)
  @Type(() => Number)
  unitCost: number;

  /** Arrived damaged, in `unit`: recorded and valued, not stocked. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  damagedQuantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** A goods receipt without a purchase order (RX-04): supplier + cost. */
export class CreateGoodsReceiptDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  supplierId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => DirectReceiptLineDto)
  lines: DirectReceiptLineDto[];

  @IsOptional()
  @IsString()
  @MaxLength(SUPPLIER_INVOICE_NO_MAX)
  supplierInvoiceNo?: string;

  @IsOptional()
  @Matches(DATE_KEY)
  supplierInvoiceDate?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(GOODS_RECEIPT_CHARGE_MAX)
  @Type(() => Number)
  freightAmount?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(GOODS_RECEIPT_CHARGE_MAX)
  @Type(() => Number)
  otherCharges?: number;

  @IsOptional()
  @IsIn(LANDED_COST_BASES)
  landedBasis?: LandedCostBasis;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** A retry with the same key returns the first receipt without receiving twice. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

export class GoodsReceiptListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  purchaseOrderId?: string;

  @IsOptional()
  @IsIn(GOODS_RECEIPT_KINDS)
  kind?: string;

  /** GRN number, supplier invoice number or supplier name (contains). */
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

export class GoodsReceiptLookupQueryDto {
  /** A scanned barcode or a typed SKU. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  code: string;

  /** Find the open line of this PO it receives into. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  purchaseOrderId?: string;
}
