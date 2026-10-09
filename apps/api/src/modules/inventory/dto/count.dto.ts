import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
import { Type } from 'class-transformer';
import {
  COUNT_VARIANCE_REASONS,
  INVENTORY_CATEGORIES,
  STOCK_COUNT_STATUSES,
  STOCK_COUNT_TYPES,
  type CountVarianceReason,
  type InventoryCategory,
  type StockCountStatus,
  type StockCountType,
} from '@ocopus/domain';
import { IsDateKey } from 'src/lib/common/decorators/is-date-key.decorator';

/** What a new count covers (brief §5.4). */
export class StockCountScopeDto {
  /** cycle: these categories. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16) // INVENTORY_CATEGORIES.length (a literal so OpenAPI documents it)
  @IsIn(INVENTORY_CATEGORIES, { each: true })
  categories?: InventoryCategory[];

  /** spot: these items. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000) // MAX_COUNT_LINES
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  itemIds?: string[];

  /** cycle: items not counted in this many days (or never). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  notCountedDays?: number;
}

/**
 * `POST …/inventory/counts` (MANAGER+). full = every active stock item;
 * cycle = `categories` and/or `notCountedDays`; spot = `itemIds`.
 */
export class CreateStockCountDto {
  @IsIn(STOCK_COUNT_TYPES)
  type: StockCountType;

  @IsOptional()
  @ValidateNested()
  @Type(() => StockCountScopeDto)
  scope?: StockCountScopeDto;

  /** STAFF don't see expected (default: the business setting). */
  @IsOptional()
  @IsBoolean()
  blind?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** Client-minted, resent on retry: a retry returns the same count. */
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  idempotencyKey: string;
}

/** One unit entry of a counted line ("2 case", "3.4 kg"). */
export class CountEntryPartDto {
  /** Any of the item's units (standard or custom). */
  @IsString()
  @MaxLength(30) // CUSTOM_UNIT_NAME_MAX
  unit: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100_000_000)
  qty: number;
}

export class CountLineInputDto {
  @IsString()
  @MaxLength(64)
  inventoryItemId: string;

  /**
   * The units as counted, added up in the base unit. Empty clears the line
   * (back to "not counted": left out of the post, never zero).
   */
  @IsArray()
  @ArrayMaxSize(4) // MAX_COUNT_ENTRY_PARTS
  @ValidateNested({ each: true })
  @Type(() => CountEntryPartDto)
  entry: CountEntryPartDto[];
}

/** `PATCH …/counts/:id/lines`: saved as you go; resending a line is a no-op. */
export class UpdateCountLinesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CountLineInputDto)
  lines: CountLineInputDto[];
}

export class CountLineReasonDto {
  @IsString()
  @MaxLength(64)
  inventoryItemId: string;

  @IsIn(COUNT_VARIANCE_REASONS)
  reasonCode: CountVarianceReason;

  /** Required with `other`. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * `POST …/counts/:id/post` (MANAGER+). Every counted line outside its band
 * needs a reason (422 `COUNT_LINE_REASON_REQUIRED`); lines inside post as
 * absorbed. Uncounted lines are left out.
 */
export class PostStockCountDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000) // MAX_COUNT_LINES
  @ValidateNested({ each: true })
  @Type(() => CountLineReasonDto)
  reasons?: CountLineReasonDto[];

  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  idempotencyKey: string;
}

export class StockCountListQueryDto {
  @IsOptional()
  @IsIn(STOCK_COUNT_STATUSES)
  status?: StockCountStatus;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

/** `GET …/inventory/variance`: no dates = since the last count. */
export class VarianceQueryDto {
  /** YYYY-MM-DD, business time zone. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateKey()
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateKey()
  to?: string;

  @IsOptional()
  @IsIn(INVENTORY_CATEGORIES)
  category?: InventoryCategory;
}

/** `GET …/inventory/wastage`: no dates = this week (Monday to today). */
export class WastageQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateKey()
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateKey()
  to?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}
