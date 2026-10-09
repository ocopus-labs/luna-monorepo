import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

/** `POST …/purchase-orders/auto-reorder/rules` (INV-FR-31). Quantities in the item's display unit. */
export class CreateAutoReorderRuleDto {
  @IsString()
  @IsNotEmpty()
  inventoryItemId: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  reorderPoint: number;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  reorderQuantity: number;

  /** The supplier the draft goes to; null/absent = no default (draft without supplier). */
  @IsOptional()
  @IsString()
  supplierId?: string | null;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
