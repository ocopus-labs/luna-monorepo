import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  INVENTORY_CATEGORIES,
  INVENTORY_KINDS,
  INVENTORY_UNITS,
  type InventoryCategory,
  type InventoryKind,
} from '@ocopus/domain';
import {
  DISPLAY_UNIT_VALUES,
  InventoryUnitInputDto,
} from './create-inventory.dto';
import { IsDateKey } from 'src/lib/common/decorators/is-date-key.decorator';

/**
 * `PATCH …/inventory/:id`: whitelisted fields only (BE-INV-10). Stock is
 * never set here (use a movement) and `status` is always derived. A display
 * unit outside the item's base family is refused (`UNIT_FAMILY_LOCKED`) once
 * the item has stock or recipe lines.
 */
export class UpdateInventoryItemDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  sku?: string;

  @IsEnum(INVENTORY_CATEGORIES)
  @IsOptional()
  category?: InventoryCategory;

  @IsOptional()
  @IsIn(INVENTORY_KINDS)
  kind?: InventoryKind;

  @IsOptional()
  @IsIn(DISPLAY_UNIT_VALUES)
  displayUnit?: string;

  /** Legacy alias of `displayUnit`. */
  @IsEnum(INVENTORY_UNITS)
  @IsOptional()
  unit?: string;

  /** Replaces the item's custom units when present. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => InventoryUnitInputDto)
  units?: InventoryUnitInputDto[];

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100_000_000)
  @Type(() => Number)
  parLevel?: number;

  /** Legacy alias of `parLevel`. */
  @IsNumber()
  @Min(0)
  @Type(() => Number)
  @IsOptional()
  minimumStock?: number;

  /**
   * Sets the average cost (₹ per display unit) directly: a correction, not a
   * receipt. Audited.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  @Type(() => Number)
  unitCost?: number;

  /** Legacy alias of `unitCost`. */
  @IsNumber()
  @Min(0)
  @Type(() => Number)
  @IsOptional()
  costPerUnit?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  yieldPct?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  tolerancePct?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  toleranceAbs?: number | null;

  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  @IsOptional()
  @IsBoolean()
  gatesAvailability?: boolean;

  @IsOptional()
  @IsBoolean()
  restockOnReturn?: boolean;

  @IsBoolean()
  @IsOptional()
  trackExpiry?: boolean;

  /**
   * A calendar date in the business's time zone, YYYY-MM-DD (BE-INV-23);
   * null clears it.
   */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'expiryDate must be YYYY-MM-DD' })
  @IsDateKey()
  expiryDate?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  barcode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  barcodeFormat?: string;
}
