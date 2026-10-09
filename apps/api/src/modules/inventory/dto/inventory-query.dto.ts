import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { INVENTORY_KINDS } from '@ocopus/domain';

/** `GET …/inventory` filters (all optional; the URL holds them). */
export class InventoryListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  category?: string;

  /** in_stock, low_stock, out_of_stock, count_needed, discontinued. */
  @IsOptional()
  @IsIn([
    'in_stock',
    'low_stock',
    'out_of_stock',
    'count_needed',
    'discontinued',
  ])
  status?: string;

  @IsOptional()
  @IsIn(INVENTORY_KINDS)
  kind?: string;

  /** Name (contains), SKU (prefix) or exact barcode (BE-INV-22). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  /** `false` lists archived items. Default: active only. */
  @IsOptional()
  @IsIn(['true', 'false'])
  active?: string;

  /** Legacy: low or out. */
  @IsOptional()
  @IsIn(['true', 'false'])
  lowStock?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

/** `GET …/inventory/:id/movements`. */
export class StockMovementQueryDto {
  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;

  /** One ledger kind (sale, waste, add…). */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  kind?: string;
}

/** `GET …/inventory/export`. */
export class InventoryExportQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  category?: string;

  @IsOptional()
  @IsIn(['in_stock', 'low_stock', 'out_of_stock', 'count_needed'])
  status?: string;

  /** The same filters as the stock list, so the file holds what's on screen. */
  @IsOptional()
  @IsIn(INVENTORY_KINDS)
  kind?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

/** `GET …/inventory/expiring`: 1–90 days ahead (default 7). */
export class InventoryExpiringQueryDto {
  /** Whole days ahead, 1–90 (400 otherwise; BE-INV-23). */
  @IsOptional()
  @Matches(/^(?:[1-9]|[1-8][0-9]|90)$/, {
    message: 'days must be a whole number from 1 to 90',
  })
  days?: string;
}
