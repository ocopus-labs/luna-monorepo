import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
import { MAX_PURCHASE_ORDER_LINES } from '@ocopus/domain';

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
}
