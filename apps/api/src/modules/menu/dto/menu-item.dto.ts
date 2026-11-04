import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsInt,
  IsBoolean,
  IsArray,
  IsIn,
  IsUrl,
  ValidateNested,
  ValidateIf,
  Min,
  Max,
  MaxLength,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  ValidateBy,
  buildMessage,
  type ValidationOptions,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  MenuNameTranslationsDto,
  MenuTextTranslationsDto,
} from './menu-translations.dto';

/**
 * Money on the catalog: a finite number with at most two decimals (the INR
 * minor unit), never NaN/Infinity, never negative. Prices are stored as JSON
 * numbers in the menu blob, so the decimal limit is what keeps them exact.
 */
export const CATALOG_PRICE_RULES = {
  allowNaN: false,
  allowInfinity: false,
} as const;
export const CATALOG_MAX_PRICE = 9_999_999.99;

/**
 * At most two decimals. Not `IsNumber({ maxDecimalPlaces })`: that splits
 * `toString()` on '.', so an exponent value like `1e-7` throws inside the
 * validator and the request 500s instead of 400ing.
 */
export function IsMoneyPrecision(options?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isMoneyPrecision',
      validator: {
        validate: (value: unknown) =>
          typeof value === 'number' &&
          Number.isFinite(value) &&
          Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
        defaultMessage: buildMessage(
          (each) => `${each}$property must have at most two decimal places`,
          options,
        ),
      },
    },
    options,
  );
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Trimmed; blank is `null` (cleared), so a code is never stored as ''. */
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** Present = validate (so `null` is refused); absent = skip. */
const present = (_: object, value: unknown) => value !== undefined;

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

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price: number;

  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;

  /** `false` marks the option sold out: orders carrying it are refused. */
  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  @IsNumber()
  sortOrder: number;

  /** The name in Hindi / Marathi (i18n PR 4); `null` removes it. */
  @ValidateNested()
  @Type(() => MenuNameTranslationsDto)
  @IsOptional()
  translations?: MenuNameTranslationsDto | null;
}

export class MenuItemModifiersDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @ArrayMaxSize(50)
  @IsOptional()
  sizes?: MenuItemModifierDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @ArrayMaxSize(50)
  @IsOptional()
  spiceLevels?: MenuItemModifierDto[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  @IsOptional()
  preparation?: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemModifierDto)
  @ArrayMaxSize(100)
  @IsOptional()
  addOns?: MenuItemModifierDto[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  @IsOptional()
  removals?: string[];
}

export class MenuItemIngredientDto {
  @IsString()
  @IsNotEmpty()
  inventoryItemId: string;

  @IsNumber({ maxDecimalPlaces: 3, allowNaN: false, allowInfinity: false })
  @Min(0.001)
  quantityUsed: number;

  @IsString()
  @IsNotEmpty()
  unit: string;
}

export class ComboComponentDto {
  /** Another item of this business's menu; never the combo itself. */
  @IsString()
  @IsNotEmpty()
  menuItemId: string;

  /** Ignored: the server stores the component item's current name. */
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @IsInt()
  @Min(1)
  @Max(99)
  quantity: number;
}

/**
 * The optional item fields, shared by create and update. On update, `null`
 * clears the field (it is removed from the item, so the response omits it);
 * an absent key leaves it unchanged.
 */
export class MenuItemOptionalFieldsDto {
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string | null;

  /**
   * The name and description in Hindi / Marathi (i18n PR 4). Replaces the
   * whole set; `null` removes it. Untranslated = the stored name shows.
   */
  @ValidateNested()
  @Type(() => MenuTextTranslationsDto)
  @IsOptional()
  translations?: MenuTextTranslationsDto | null;

  /**
   * An https URL (or a `data:` image, uploaded server-side). `null` removes
   * the image.
   */
  @IsOptional()
  @ValidateIf((o) => o.image && !o.image.startsWith('data:'))
  @IsUrl({}, { message: 'image must be a valid URL' })
  image?: string | null;

  /**
   * Who to credit for the photo ("Open Food Facts contributors, CC BY-SA"),
   * when it was copied from a public product database. A new `image` sent
   * without it clears it (the credit belongs to the photo); `null` clears.
   */
  @ApiProperty({ type: String, required: false, nullable: true })
  @Transform(trimToNull)
  @IsString()
  @IsOptional()
  @MaxLength(200)
  imageCredit?: string | null;

  @IsBoolean()
  @IsOptional()
  isVegetarian?: boolean | null;

  @IsBoolean()
  @IsOptional()
  isVegan?: boolean | null;

  @IsBoolean()
  @IsOptional()
  isGlutenFree?: boolean | null;

  /** `null`/absent = inherit the category's setting. */
  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean | null;

  @IsBoolean()
  @IsOptional()
  isCombo?: boolean | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComboComponentDto)
  @ArrayMaxSize(50)
  @IsOptional()
  comboComponents?: ComboComponentDto[] | null;

  /** Minutes. */
  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(1440)
  preparationTime?: number | null;

  @ValidateNested()
  @Type(() => MenuItemModifiersDto)
  @IsOptional()
  modifiers?: MenuItemModifiersDto | null;

  /**
   * Library modifier groups attached to the item, in display order (BE-43).
   * Replaces the whole list; every id must be one of this business's groups.
   */
  @IsArray()
  @IsString({ each: true })
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsOptional()
  modifierGroupIds?: string[] | null;

  /** HSN/SAC code at launch. */
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(20)
  taxCode?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  taxCategory?: string | null;

  /** Percent, 0-100. */
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @IsOptional()
  @Min(0)
  @Max(100)
  customTaxRate?: number | null;

  /**
   * @deprecated Legacy recipe body: becomes the base recipe when the
   * `inventory` feature is on, ignored otherwise. Use
   * `PUT …/menu/items/:itemId/recipe`.
   */
  @ApiProperty({
    deprecated: true,
    required: false,
    type: () => [MenuItemIngredientDto],
    nullable: true,
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuItemIngredientDto)
  @ArrayMaxSize(100)
  @IsOptional()
  ingredients?: MenuItemIngredientDto[] | null;

  /** Unique within the business (409 on a duplicate). */
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(100)
  barcode?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  barcodeFormat?: string | null;

  /**
   * RX-13: the item's own SKU (retail). Unique among the business's items
   * and variants (`catalog_codes`; 409 on a duplicate). Blank clears it.
   */
  @ApiProperty({ type: String, required: false, nullable: true })
  @Transform(trimToNull)
  @IsString()
  @IsOptional()
  @MaxLength(64)
  sku?: string | null;

  /**
   * RX-13: the style code one style's variants share (`DJ-24`): the till
   * searches by it and the variant generator's `{style}` token uses it.
   * Not a scan code (not unique). Blank clears it.
   */
  @ApiProperty({ type: String, required: false, nullable: true })
  @Transform(trimToNull)
  @IsString()
  @IsOptional()
  @MaxLength(40)
  styleCode?: string | null;

  // ── Service fields (salon, spa, clinic; deferred at launch) ──────────
  // Upper bounds are sanity limits, not policy: a single booking longer than a
  // 24h day, or an 8h changeover, is a typo rather than a business rule.

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(1440)
  durationMinutes?: number | null;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferBeforeMinutes?: number | null;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(480)
  bufferAfterMinutes?: number | null;

  /** Active members of this business; empty = anyone. */
  @IsArray()
  @IsString({ each: true })
  @ArrayUnique()
  @ArrayMaxSize(200)
  @IsOptional()
  eligibleStaffIds?: string[] | null;

  /**
   * Whether this service occupies a chair, room or machine. Explicit, because
   * "empty means any" -- the convention `eligibleStaffIds` uses -- would make
   * every service in the catalog start consuming a room the day a salon adds
   * its first one.
   */
  @IsBoolean()
  @IsOptional()
  requiresResource?: boolean | null;

  /** This business's resources; empty or absent = any active resource. */
  @IsArray()
  @IsString({ each: true })
  @ArrayUnique()
  @ArrayMaxSize(200)
  @IsOptional()
  eligibleResourceIds?: string[] | null;

  // `commissionType` / `commissionValue` are deliberately not accepted here:
  // the global whitelist strips them, so only rate-setting roles can set them
  // once SCH-06 adds a role-gated path.
}

export class CreateMenuItemDto extends MenuItemOptionalFieldsDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price: number;

  @IsString()
  @IsNotEmpty()
  categoryId: string;

  /** Defaults to true. */
  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  /** Defaults to the end of the category. */
  @IsNumber()
  @IsOptional()
  sortOrder?: number;
}

/**
 * A diff: absent keys are unchanged. `name`, `price`, `categoryId`,
 * `isAvailable` and `sortOrder` can't be cleared (`null` is a 400); the
 * optional fields clear with `null`.
 */
export class UpdateMenuItemDto extends MenuItemOptionalFieldsDto {
  @Transform(trim)
  @ValidateIf(present)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ValidateIf(present)
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price?: number;

  @ValidateIf(present)
  @IsString()
  @IsNotEmpty()
  categoryId?: string;

  @ValidateIf(present)
  @IsBoolean()
  isAvailable?: boolean;

  @ValidateIf(present)
  @IsNumber()
  sortOrder?: number;

  /**
   * CAT-3: the `version` the editor loaded. A newer stored version is a 409
   * `CATALOG_VERSION_CONFLICT` and nothing is written. Absent = last writer
   * wins for this row (older clients).
   */
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedVersion?: number;
}

export class BulkPriceUpdateItemDto {
  @IsString()
  @IsNotEmpty()
  itemId: string;

  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  newPrice: number;
}

/** `PATCH …/menu/items/bulk-price`: only the rows that change. */
export class BulkUpdatePricesDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkPriceUpdateItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  updates: BulkPriceUpdateItemDto[];
}

/** `POST …/menu/items/bulk-availability`. */
export class BulkAvailabilityDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  itemIds: string[];

  @IsBoolean()
  isAvailable: boolean;
}

/** `PUT …/menu/items/:itemId/modifier-groups`: the full ordered list. */
export class SetItemModifierGroupsDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayUnique()
  @ArrayMaxSize(50)
  modifierGroupIds: string[];
}

/** `POST …/menu/items/:itemId/modifier-groups`: attach one group. */
export class AttachItemModifierGroupDto {
  @IsString()
  @IsNotEmpty()
  modifierGroupId: string;

  /** 0-based position; absent or past the end = append. */
  @IsInt()
  @Min(0)
  @IsOptional()
  position?: number;
}

/** `GET …/menu/items` query. */
export class ListMenuItemsQueryDto {
  /**
   * Case-insensitive match on name, description, barcode, SKU or style
   * code, or a variant's barcode or SKU.
   */
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(100)
  q?: string;

  @IsString()
  @IsOptional()
  categoryId?: string;

  /** `true` = available only, `false` = 86'd only, absent = both. */
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  /**
   * UI-4b: `out` = only items with stock links and nothing on hand in any
   * of them (the Products list's "Sold out").
   */
  @IsIn(['out'])
  @IsOptional()
  stock?: 'out';

  /** 1-based. Ignored when `offset` is sent. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number;

  /** Default 50, max 200. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  @IsOptional()
  limit?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  offset?: number;
}

/** `POST …/menu/favorites`. */
export class AddFavoriteDto {
  @IsString()
  @IsNotEmpty()
  menuItemId: string;
}

/** UI-4b `GET …/menu/stock-summary?ids=a,b,c`: the items on one list page. */
export class StockSummaryQueryDto {
  /** Comma-separated item ids, at most 200 (one list page). */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean)
      : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  ids: string[];
}

/** UI-4b `GET …/menu/items/:itemId/variants/sales`. */
export class ItemSalesQueryDto {
  /** Business days back from today, today included. Default 30. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  days?: number;
}
