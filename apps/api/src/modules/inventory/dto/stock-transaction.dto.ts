import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  ADJUST_REASONS,
  CUSTOM_UNIT_NAME_MAX,
  MANUAL_MOVEMENT_KINDS,
  WASTE_REASONS,
  type ManualMovementKind,
} from '@ocopus/domain';
import { TRANSACTION_TYPES, TransactionType } from '../interfaces';

/**
 * `POST …/inventory/:id/movements` (BE-INV-06). By role: STAFF `add` (no
 * cost) and `waste`; `remove` and `adjust` MANAGER+ (403
 * `STOCK_ACTION_NOT_ALLOWED`). `waste`/`remove`/`adjust` need `reasonCode`
 * (422 `REASON_REQUIRED`); `other` needs a `note`. A manual `waste`/`remove`
 * can't go below zero (422 `STOCK_WOULD_GO_NEGATIVE`).
 */
export class StockMovementDto {
  @IsIn(MANUAL_MOVEMENT_KINDS)
  kind: ManualMovementKind;

  /**
   * add/waste/remove: how much (> 0). adjust: the new on-hand ("Set on hand
   * to"), ≥ 0; the API posts the difference.
   */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(100_000_000)
  qty: number;

  /** Any of the item's units (standard or custom). Default: its display unit. */
  @IsOptional()
  @IsString()
  @MaxLength(CUSTOM_UNIT_NAME_MAX)
  unit?: string;

  /** `add` only, MANAGER+: ₹ per `unit`; updates the weighted average. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  unitCost?: number;

  @IsOptional()
  @IsIn([...WASTE_REASONS, ...ADJUST_REASONS])
  reasonCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** A retry with the same key returns the first result and moves nothing. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

/**
 * Legacy `POST …/inventory/:id/transaction`, mapped onto movements for one
 * release (`type` → `kind`, `quantity` in the display unit, `reason` as the
 * note). The same role and reason rules apply.
 */
export class StockTransactionDto {
  @IsIn(Object.values(TRANSACTION_TYPES))
  type: TransactionType;

  @IsNumber()
  @Min(0)
  @Type(() => Number)
  quantity: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsIn([...WASTE_REASONS, ...ADJUST_REASONS])
  reasonCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  reference?: string;
}
