import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsArray,
  IsUrl,
  ValidateNested,
  ValidateIf,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class MenuItemModifierDto {
  /**
   * The option's id. Send it back unchanged when editing; the server keeps an
   * existing option's id (matched by id, else by name) and mints one for a
   * new option sent without it (BE-04).
   */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(100)
  id?: string;

  @IsString()
  @IsNotEmpty()
  name: string;

  @IsNumber()
  @Min(0)
  price: number;

  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;

  @IsNumber()
  sortOrder: number;
}

export class MenuItemModifiersDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @IsOptional()
  sizes?: MenuItemModifierDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @IsOptional()
  spiceLevels?: MenuItemModifierDto[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  preparation?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @IsOptional()
  addOns?: MenuItemModifierDto[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  removals?: string[];
}

export class MenuItemIngredientDto {
  @IsString()
  @IsNotEmpty()
  inventoryItemId: string;

  @IsNumber()
  @Min(0.001)
  quantityUsed: number;

  @IsString()
  @IsNotEmpty()
  unit: string;
}

export class CreateMenuItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsNumber()
  @Min(0)
  price: number;

  @IsOptional()
  @ValidateIf((o) => o.image && !o.image.startsWith('data:'))
  @IsUrl({}, { message: 'image must be a valid URL' })
  image?: string;

  @IsString()
  @IsNotEmpty()
  categoryId: string;

  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  @IsBoolean()
  @IsOptional()
  isVegetarian?: boolean;

  @IsBoolean()
  @IsOptional()
  isVegan?: boolean;

  @IsBoolean()
  @IsOptional()
  isGlutenFree?: boolean;

  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean | null;

  @IsBoolean()
  @IsOptional()
  isCombo?: boolean;

  @IsArray()
  @IsOptional()
  comboComponents?: { menuItemId: string; name: string; quantity: number }[];

  @IsNumber()
  @IsOptional()
  @Min(0)
  preparationTime?: number;

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  @ValidateNested()
  @Type(() => MenuItemModifiersDto)
  @IsOptional()
  modifiers?: MenuItemModifiersDto;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  taxCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  taxCategory?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  customTaxRate?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemIngredientDto)
  @IsOptional()
  ingredients?: MenuItemIngredientDto[];

  @IsString()
  @IsOptional()
  @MaxLength(100)
  barcode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  barcodeFormat?: string;

  // ── Service fields (salon, spa, clinic) ──────────────────────────────
  // Upper bounds are sanity limits, not policy: a single booking longer than a
  // 24h day, or an 8h changeover, is a typo rather than a business rule.

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(1440)
  durationMinutes?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferBeforeMinutes?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferAfterMinutes?: number;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  eligibleStaffIds?: string[];

  /**
   * Whether this service occupies a chair, room or machine. Explicit, because
   * "empty means any" -- the convention `eligibleStaffIds` uses -- would make
   * every service in the catalog start consuming a room the day a salon adds
   * its first one.
   */
  @IsBoolean()
  @IsOptional()
  requiresResource?: boolean;

  /** Empty or absent means any active resource: the "any chair" case. */
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  eligibleResourceIds?: string[];
}

export class BulkPriceUpdateItemDto {
  @IsString()
  @IsNotEmpty()
  itemId: string;

  @IsNumber()
  @Min(0)
  newPrice: number;
}

export class BulkUpdatePricesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkPriceUpdateItemDto)
  updates: BulkPriceUpdateItemDto[];
}

export class UpdateMenuItemDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  price?: number;

  @IsOptional()
  @ValidateIf((o) => o.image && !o.image.startsWith('data:'))
  @IsUrl({}, { message: 'image must be a valid URL' })
  image?: string;

  @IsString()
  @IsOptional()
  categoryId?: string;

  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  @IsBoolean()
  @IsOptional()
  isVegetarian?: boolean;

  @IsBoolean()
  @IsOptional()
  isVegan?: boolean;

  @IsBoolean()
  @IsOptional()
  isGlutenFree?: boolean;

  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean | null;

  @IsBoolean()
  @IsOptional()
  isCombo?: boolean;

  @IsArray()
  @IsOptional()
  comboComponents?: { menuItemId: string; name: string; quantity: number }[];

  @IsNumber()
  @IsOptional()
  @Min(0)
  preparationTime?: number;

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  @ValidateNested()
  @Type(() => MenuItemModifiersDto)
  @IsOptional()
  modifiers?: MenuItemModifiersDto;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  taxCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  taxCategory?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  customTaxRate?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemIngredientDto)
  @IsOptional()
  ingredients?: MenuItemIngredientDto[];

  @IsString()
  @IsOptional()
  @MaxLength(100)
  barcode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  barcodeFormat?: string;

  // ── Service fields (salon, spa, clinic) — see CreateMenuItemDto ──────

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(1440)
  durationMinutes?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferBeforeMinutes?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferAfterMinutes?: number;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  eligibleStaffIds?: string[];

  /**
   * Whether this service occupies a chair, room or machine. Explicit, because
   * "empty means any" -- the convention `eligibleStaffIds` uses -- would make
   * every service in the catalog start consuming a room the day a salon adds
   * its first one.
   */
  @IsBoolean()
  @IsOptional()
  requiresResource?: boolean;

  /** Empty or absent means any active resource: the "any chair" case. */
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  eligibleResourceIds?: string[];
}
