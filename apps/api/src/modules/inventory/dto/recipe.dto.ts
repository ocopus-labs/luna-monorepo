import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { MAX_RECIPE_LINES } from '@ocopus/domain';

/** One ingredient row: `[qty] [unit] [ingredient]` (inventory-brief §5.2). */
export class RecipeLineInputDto {
  @IsString()
  @MaxLength(100)
  inventoryItemId: string;

  /** In `unit`; up to 3 dp. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  qty: number;

  /** A unit of the ingredient's family (g, kg…) or one of its own units ("Cup"). */
  @IsString()
  @MaxLength(30)
  unit: string;

  /** Use this yield here instead of the ingredient's ("already peeled": 100). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100)
  yieldPctOverride?: number | null;
}

export class RecipeLinesDto {
  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_LINES)
  @ValidateNested({ each: true })
  @Type(() => RecipeLineInputDto)
  lines: RecipeLineInputDto[];
}

/** A size or add-on's recipe on one item (D7). */
export class SaveOptionRecipeDto {
  @IsString()
  @MaxLength(100)
  optionId: string;

  /** `scale` the base (sizes), `replace` it (own recipe), or `add` lines (add-ons). */
  @IsIn(['scale', 'add', 'replace'])
  mode: 'scale' | 'add' | 'replace';

  /** `scale` only: ×1.5 for Large. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(100)
  scaleFactor?: number | null;

  /** `add` / `replace` only. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_LINES)
  @ValidateNested({ each: true })
  @Type(() => RecipeLineInputDto)
  lines?: RecipeLineInputDto[];
}

/**
 * `PUT …/menu/items/:itemId/recipe`: the item's whole recipe set. `base`
 * null or empty = no recipe (the item stops consuming stock and can't go
 * out of stock on its own, D16). Options not listed lose their recipes.
 */
export class SaveItemRecipeDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => RecipeLinesDto)
  base?: RecipeLinesDto | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SaveOptionRecipeDto)
  options?: SaveOptionRecipeDto[];

  /** "Stop selling when out" (default on). */
  @IsOptional()
  @IsBoolean()
  stopWhenOut?: boolean;
}

/** `PUT …/menu/modifier-groups/:groupId/options/:optionId/recipe`. */
export class SaveGroupOptionRecipeDto {
  @IsIn(['add', 'replace'])
  mode: 'add' | 'replace';

  @IsArray()
  @ArrayMaxSize(MAX_RECIPE_LINES)
  @ValidateNested({ each: true })
  @Type(() => RecipeLineInputDto)
  lines: RecipeLineInputDto[];
}
