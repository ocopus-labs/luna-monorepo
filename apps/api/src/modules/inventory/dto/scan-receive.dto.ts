import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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

/** Most one scan may add, in the item's display unit (BE-INV-24). */
export const MAX_SCAN_QUANTITY = 1000;
/** Scans one request may carry. */
export const MAX_SCANS = 100;

export class ScanReceiveItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  barcode: string;

  /** In the item's display unit; at most {@link MAX_SCAN_QUANTITY} per scan. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(MAX_SCAN_QUANTITY)
  @Type(() => Number)
  quantity: number;
}

/**
 * `POST …/inventory/scan-receive` (BE-INV-24): stock arriving without a PO,
 * by barcode. One transaction for every scan; a retry with the same key adds
 * nothing twice. STAFF must give a note, and an item on an open PO is
 * received against the PO instead (409 `RECEIVE_USE_PO`).
 */
export class ScanReceiveDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SCANS)
  @ValidateNested({ each: true })
  @Type(() => ScanReceiveItemDto)
  items: ScanReceiveItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;

  /** Where it came from ("Bought at the market"). Required for STAFF. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
