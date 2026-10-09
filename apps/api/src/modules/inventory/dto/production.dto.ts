import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_PRODUCTION_BATCHES, MAX_RECIPE_LINES } from '@ocopus/domain';
import { RecipeLineInputDto } from './recipe.dto';
import type { InventoryItemDto } from './inventory-response.dto';

/**
 * `PUT …/inventory/:id/recipe`: what one batch of a prep item is made from
 * and how much it yields (inventory-brief §5.8, §6.3, D18). An empty `lines`
 * removes the recipe.
 */
export class SavePrepRecipeDto {
  /** Batch yield in `yieldUnit` ("5" L). */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  yieldQty: number;

  /** A unit of the prep item; default its display unit. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  yieldUnit?: string;

  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_LINES)
  @ValidateNested({ each: true })
  @Type(() => RecipeLineInputDto)
  lines: RecipeLineInputDto[];
}

/** `POST …/inventory/:id/produce` (§5.8). */
export class ProduceBatchDto {
  /** ×1 = one recipe yield. Up to 3 dp. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(MAX_PRODUCTION_BATCHES)
  @Type(() => Number)
  batches: number;

  /** What actually came out, in `actualYieldUnit`. Default: the planned yield. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(10_000_000)
  @Type(() => Number)
  actualYield?: number;

  /** Default: the prep item's display unit. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  actualYieldUnit?: string;

  /** Required when the yield is outside the prep-yield tolerance ("Reduced longer"). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  /** A retry with the same key returns the first batch without producing twice. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}

/** `GET …/inventory/prep/batches`. */
export class ProductionBatchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  prepItemId?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

// ── Responses (BE-INV-20) ──────────────────────────────────────────────

export class PrepRecipeLineDto {
  inventoryItemId: string;
  name: string;
  kind: string;
  baseUnit: string;
  displayUnit: string;
  archived: boolean;
  trackStock: boolean;
  qty: string;
  unit: string;
  /** Net per batch, base units. */
  qtyBase: string;
  /** Gross per batch (net ÷ yield), base units. */
  grossBase: string;
  yieldPct: string;
  yieldPctOverride: string | null;
  /** On hand now, base units. */
  stockBase: string;
  /** Per batch; MGR+/ACCT only. */
  lineCost?: string;
}

export class PrepRecipeDto {
  id: string;
  version: number;
  /** One batch's yield, base units. */
  yieldBase: string;
  lines: PrepRecipeLineDto[];
  /** Ingredients of one batch at today's average cost; MGR+/ACCT only. */
  batchCost?: string;
  /** batchCost ÷ yieldBase, per base unit; MGR+/ACCT only. */
  plannedUnitCostBase?: string;
}

export class PrepRecipeResponseDto {
  recipe: PrepRecipeDto | null;
}

export class PrepItemSummaryDto {
  item: InventoryItemDto;
  /** null = no recipe yet (can't be produced). */
  yieldBase: string | null;
  ingredientCount: number;
  lastProducedAt: string | null;
}

export class PrepItemListResponseDto {
  items: PrepItemSummaryDto[];
}

export class ProductionBatchDto {
  id: string;
  prepItemId: string;
  prepItemName: string;
  baseUnit: string;
  displayUnit: string;
  recipeVersion: number;
  batches: string;
  plannedYieldBase: string;
  actualYieldBase: string;
  yieldVariancePct: string;
  /** Outside the prep-yield tolerance. */
  outsideTolerance: boolean;
  note: string | null;
  producedBy: string;
  producedAt: string;
  /** MGR+/ACCT only. */
  ingredientsValue?: string;
  unitCostBase?: string;
}

export class ProductionBatchListResponseDto {
  batches: ProductionBatchDto[];
  total: number;
}

export class ProduceBatchResponseDto {
  message: string;
  batch: ProductionBatchDto;
  item: InventoryItemDto;
  idempotentReplay?: boolean;
}
