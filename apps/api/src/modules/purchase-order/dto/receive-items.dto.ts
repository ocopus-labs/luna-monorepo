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
import { DATE_KEY } from './create-purchase-order.dto';
import {
  GOODS_RECEIPT_CHARGE_MAX,
  LANDED_COST_BASES,
  MAX_PURCHASE_ORDER_LINES,
  SUPPLIER_INVOICE_NO_MAX,
  type LandedCostBasis,
} from '@ocopus/domain';

/** One line of a receive (INV-FR-27, BE-INV-14). Quantities in the line's unit. */
export class ReceiveItemDto {
  @IsString()
  @IsNotEmpty()
  purchaseOrderItemId: string;

  /**
   * What arrived now, as weighed or counted, in the line's purchase unit
   * (3 dp). 0 only together with `closeShort` (nothing more is coming).
   */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  receivedQuantity: number;

  /**
   * Actual price per purchase unit, if it differs from the PO (MGR+; STAFF
   * receive at the PO price). Updates the weighted average.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(10_000_000)
  @Type(() => Number)
  unitCost?: number;

  /**
   * RX-04: arrived damaged, in the line's purchase unit: recorded and valued
   * at the line's price, never stocked, and not counted as received (the
   * line stays open for a replacement unless closed short).
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  damagedQuantity?: number;

  /** Close the line even though it is short beyond tolerance (MGR+, needs a reason). */
  @IsOptional()
  @IsBoolean()
  closeShort?: boolean;

  /** Over-delivery or close-short reason (`RECEIVE_OVER_REASONS` / `RECEIVE_SHORT_REASONS`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  reasonCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReceiveItemsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items: ReceiveItemDto[];

  /** A retry with the same key returns the first result without receiving twice (BE-INV-01). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;

  /** Delivery note ("Invoice 4471, van 2"). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  // ── RX-04 GRN v2 ──
  /** The supplier's invoice number, as printed. */
  @IsOptional()
  @IsString()
  @MaxLength(SUPPLIER_INVOICE_NO_MAX)
  supplierInvoiceNo?: string;

  /** The supplier invoice's date (`YYYY-MM-DD`, not in the future). */
  @IsOptional()
  @Matches(DATE_KEY)
  supplierInvoiceDate?: string;

  /** Freight on this delivery, ₹ (cost roles), spread into the lines' cost. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(GOODS_RECEIPT_CHARGE_MAX)
  @Type(() => Number)
  freightAmount?: number;

  /** Other charges (loading, packing, octroi), ₹ (cost roles). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(GOODS_RECEIPT_CHARGE_MAX)
  @Type(() => Number)
  otherCharges?: number;

  /** How the charges are spread: by line value (default) or quantity. */
  @IsOptional()
  @IsIn(LANDED_COST_BASES)
  landedBasis?: LandedCostBasis;

  /**
   * An owner accepts prices above the approved PO price (plus the receipt
   * tolerance) on this receipt. Owners only; needs `costOverrideNote`.
   */
  @IsOptional()
  @IsBoolean()
  costOverride?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  costOverrideNote?: string;
}
