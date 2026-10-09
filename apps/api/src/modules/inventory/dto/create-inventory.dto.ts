import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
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
  CUSTOM_UNIT_NAME_MAX,
  INVENTORY_CATEGORIES,
  INVENTORY_KINDS,
  INVENTORY_UNITS,
  STANDARD_UNITS,
  type InventoryCategory,
  type InventoryKind,
} from '@ocopus/domain';
import { IsDateKey } from 'src/lib/common/decorators/is-date-key.decorator';

/** Display units the item form offers (the standard units). */
export const DISPLAY_UNIT_VALUES = Object.keys(STANDARD_UNITS);

/** A custom unit: "Bag" = 25 kg, "Case" = 24 piece, "Cup" = 120 g. */
export class InventoryUnitInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(CUSTOM_UNIT_NAME_MAX)
  name: string;

  /** How many `unit` one of it holds. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  qty: number;

  /** A standard unit of the item's family. */
  @IsIn(DISPLAY_UNIT_VALUES)
  unit: string;

  @IsOptional()
  @IsBoolean()
  isPurchaseDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isCountDefault?: boolean;
}

/** A quantity in any of the item's units (standard or custom). */
export class QuantityInputDto {
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100_000_000)
  qty: number;

  @IsString()
  @MaxLength(CUSTOM_UNIT_NAME_MAX)
  unit: string;
}

/**
 * `POST …/inventory` (inventory-brief §5.1 item form). The base family
 * (weight g, volume ml, count pc) follows the display unit and is fixed once
 * the item has stock or recipe lines (BE-INV-10). Quantities and costs are
 * entered in the display unit; the API stores base units.
 */
export class CreateInventoryItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** Omitted: generated (`INV-…`). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  sku?: string;

  @IsEnum(INVENTORY_CATEGORIES)
  category: InventoryCategory;

  @IsOptional()
  @IsIn(INVENTORY_KINDS)
  kind?: InventoryKind;

  /** kg, g, l, ml, piece, dozen, box… Sets the base family. */
  @IsOptional()
  @IsIn(DISPLAY_UNIT_VALUES)
  displayUnit?: string;

  /** Legacy alias of `displayUnit`. */
  @IsOptional()
  @IsEnum(INVENTORY_UNITS)
  unit?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => InventoryUnitInputDto)
  units?: InventoryUnitInputDto[];

  /** Opening stock in any of the item's units; posts an `add` movement. */
  @IsOptional()
  @ValidateNested()
  @Type(() => QuantityInputDto)
  openingStock?: QuantityInputDto;

  /** Legacy: opening stock in the display unit. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Type(() => Number)
  currentStock?: number;

  /** Par (low-stock) level in the display unit. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100_000_000)
  @Type(() => Number)
  parLevel?: number;

  /** Legacy alias of `parLevel`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Type(() => Number)
  minimumStock?: number;

  /** ₹ per display unit ("₹380.00 per kg"). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  @Type(() => Number)
  unitCost?: number;

  /** Legacy alias of `unitCost`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Type(() => Number)
  costPerUnit?: number;

  /** Usable share after trim/peel, 1–100 (default 100). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  yieldPct?: number;

  /** Count tolerance override: % of usage (null = category default). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  tolerancePct?: number | null;

  /** Count tolerance override: absolute, in the display unit. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  toleranceAbs?: number | null;

  /** Off: costed in recipes, never moved or counted (water, salt). */
  @IsOptional()
  @IsBoolean()
  trackStock?: boolean;

  /** Off: never takes a dish out of stock (default off for Supply). */
  @IsOptional()
  @IsBoolean()
  gatesAvailability?: boolean;

  /** Return to stock on refund (default on for Retail). */
  @IsOptional()
  @IsBoolean()
  restockOnReturn?: boolean;

  @IsBoolean()
  @IsOptional()
  trackExpiry?: boolean;

  /** A calendar date in the business's time zone, YYYY-MM-DD (BE-INV-23). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'expiryDate must be YYYY-MM-DD' })
  @IsDateKey()
  expiryDate?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  barcode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  barcodeFormat?: string;
}
