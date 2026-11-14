import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { LOCKABLE_FIELDS, PRICE_POLICIES } from 'src/modules/catalog';
import { MenuResponseDto } from 'src/modules/menu';

/** CAT-8: create the brand catalog (`POST /franchise/:id/catalog`). */
export class CreateBrandCatalogDto {
  /** ISO 4217. Brand prices apply only at member outlets in this currency. */
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Za-z]{3}$/)
  currency!: string;
}

/** CAT-8: the brand's override policy (`PATCH /franchise/:id/catalog/policy`). */
export class UpdateBrandPolicyDto {
  @ApiPropertyOptional({ enum: PRICE_POLICIES })
  @IsOptional()
  @IsIn(PRICE_POLICIES)
  pricePolicy?: (typeof PRICE_POLICIES)[number];

  /** Allowed % either side of the brand price; required for `band`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  priceBandPct?: number | null;

  @ApiPropertyOptional({ enum: LOCKABLE_FIELDS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LOCKABLE_FIELDS.length)
  @IsIn(LOCKABLE_FIELDS, { each: true })
  lockedFields?: string[];
}

export class BrandCatalogInfoDto {
  id!: string;
  franchiseId!: string;
  currency!: string;
  @ApiProperty({ enum: PRICE_POLICIES })
  pricePolicy!: (typeof PRICE_POLICIES)[number];
  /** Decimal string (e.g. "10.00"); null unless `band`. */
  @ApiProperty({ type: String, nullable: true })
  priceBandPct!: string | null;
  @ApiProperty({ enum: LOCKABLE_FIELDS, isArray: true })
  lockedFields!: string[];
}

export class BrandCatalogResponseDto {
  /** False until HQ starts the brand catalog (then `catalog` and `menu` are null). */
  started!: boolean;
  @ApiProperty({ type: BrandCatalogInfoDto, nullable: true })
  catalog!: BrandCatalogInfoDto | null;
  /** The brand rows as a menu (ids shared by every member outlet). */
  @ApiProperty({ type: MenuResponseDto, nullable: true })
  menu!: MenuResponseDto | null;
  /**
   * CQ-17b: whether brand prices include GST, from the brand's oldest live
   * outlet in the catalog's currency; null before any outlet opens.
   */
  @ApiProperty({ type: Boolean, nullable: true })
  pricesIncludeTax!: boolean | null;
}

export class BrandCatalogCreatedResponseDto {
  message!: string;
  catalog!: BrandCatalogInfoDto;
}

export class BrandPolicyResponseDto {
  catalog!: BrandCatalogInfoDto;
  /** Outlets whose overrides the new policy cleared (their revision moved). */
  outletsUpdated!: number;
}

/**
 * CAT-8b: adopt an outlet's own item into a brand item
 * (`POST /franchise/:id/catalog/adopt[/preview]`).
 */
export class AdoptIntoBrandDto {
  /** The member outlet. */
  @IsString()
  @Length(1, 64)
  businessId!: string;

  /** The outlet's own item (archived by the adopt; history keeps it). */
  @IsString()
  @Length(1, 128)
  localItemId!: string;

  /** The brand item it becomes. */
  @IsString()
  @Length(1, 128)
  brandItemId!: string;

  /**
   * The outlet item's option id → the brand item's option id, for option
   * recipes the server can't match by id or by name.
   */
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  @IsOptional()
  @IsObject()
  optionMap?: Record<string, string>;
}

export class AdoptBlockerDto {
  @ApiProperty({
    enum: [
      'no_brand_catalog',
      'currency_mismatch',
      'local_item_not_found',
      'local_item_in_combo',
      'brand_item_out_of_scope',
      'brand_item_archived',
      'brand_item_hidden',
      'already_adopted',
      'recipe_conflict',
      'option_recipe_unmapped',
      'option_map_invalid',
    ],
  })
  code!: string;
  message!: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  details?: Record<string, unknown>;
}

export class AdoptItemRefDto {
  id!: string;
  name!: string;
  /** Decimal string: what the outlet charges for it (Y: with its override). */
  price!: string;
  @ApiProperty({ type: String, nullable: true })
  taxCode!: string | null;
  @ApiProperty({ type: String, nullable: true })
  taxCategory!: string | null;
  /** Decimal string, or null. */
  @ApiProperty({ type: String, nullable: true })
  customTaxRate!: string | null;
}

export class AdoptBrandItemRefDto extends AdoptItemRefDto {
  catalogId!: string;
}

export class AdoptRecipeMoveDto {
  recipeId!: string;
  ownerType!: string;
  @ApiProperty({ type: String, nullable: true })
  fromOptionId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  toOptionId!: string | null;
  @ApiProperty({ type: String, nullable: true })
  fromOptionName!: string | null;
  @ApiProperty({ type: String, nullable: true })
  toOptionName!: string | null;
}

export class AdoptFavoritesDto {
  moved!: number;
  merged!: number;
}

export class AdoptRevisionDto {
  current!: number;
  next!: number;
}

export class AdoptPlanDto {
  businessId!: string;
  franchiseId!: string;
  @ApiProperty({ type: AdoptItemRefDto, nullable: true })
  localItem!: AdoptItemRefDto | null;
  @ApiProperty({ type: AdoptBrandItemRefDto, nullable: true })
  brandItem!: AdoptBrandItemRefDto | null;
  /** Empty = the adopt would go through. */
  blockers!: AdoptBlockerDto[];
  recipes!: AdoptRecipeMoveDto[];
  favorites!: AdoptFavoritesDto;
  groups!: string[];
  stockStateItemIds!: string[];
  revision!: AdoptRevisionDto;
  /** Open orders with a line of the outlet's item (no stock taken for those lines after the adopt). */
  openOrdersWithItem!: number;
}

export class AdoptPreviewResponseDto {
  /** True when the adopt would go through (no blockers). */
  ok!: boolean;
  plan!: AdoptPlanDto;
}

export class AdoptResponseDto {
  message!: string;
  plan!: AdoptPlanDto;
  /** The outlet's catalog revision after the adopt. */
  revision!: number;
}

/** CAT-8b: one outlet a deprecated `sync-menu` / `menu-template` call linked. */
export class BrandLinkOutletDto {
  businessId!: string;
  /** Its catalog revision after the link (its menu caches refetch). */
  revision!: number;
  /** False when the outlet's currency isn't the brand menu's (no brand items there). */
  linked!: boolean;
}

export class BrandLinkResponseDto {
  /** Always true: use the brand catalog API (`/franchise/:id/catalog`). */
  deprecated!: boolean;
  message!: string;
  outlets!: BrandLinkOutletDto[];
}

/**
 * RX-40: publish the brand catalog to outlets
 * (`POST /franchise/:id/catalog/publish`). Absent `businessIds` = every
 * outlet in the caller's HQ scope; ids outside it are ignored.
 */
export class PublishBrandCatalogDto {
  @IsOptional()
  @IsArray()
  // [] is refused (never read as "every outlet"); omit the field for all.
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  businessIds?: string[];
}

export class BrandPublishOutletDto {
  businessId!: string;
  name!: string;
  /** `ready` (preview), `published` or `skipped`. */
  @ApiProperty({ enum: ['ready', 'published', 'skipped'] })
  status!: 'ready' | 'published' | 'skipped';
  /** Why it is skipped; null otherwise. */
  @ApiProperty({
    enum: ['not_covered', 'other_currency', 'inactive', 'not_in_brand'],
    nullable: true,
  })
  reason!:
    'not_covered' | 'other_currency' | 'inactive' | 'not_in_brand' | null;
  /** The outlet's catalog revision after publishing; null otherwise. */
  @ApiProperty({ type: Number, nullable: true })
  revision!: number | null;
  /** Brand sizes given their own stock item here by this publish. */
  stockLinked!: number;
  /** Why no stock was set up for brand sizes; null when it was (or none needed). */
  @ApiProperty({
    enum: ['not_retail', 'inventory_off', 'console_access'],
    nullable: true,
  })
  stockNote!: 'not_retail' | 'inventory_off' | 'console_access' | null;
}

export class BrandPublishResponseDto {
  outlets!: BrandPublishOutletDto[];
}
