import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  Length,
  ValidateNested,
} from 'class-validator';

/** ML-5: items a share may name in one request. */
export const MAX_SHARE_ITEMS = 25;

/** One outlet item left out of a share / match (linked to nothing). */
export class ShareExclusionDto {
  @IsString()
  @Length(1, 64)
  businessId!: string;

  @IsString()
  @Length(1, 64)
  itemId!: string;
}

/**
 * ML-5: share an outlet's own items with every location
 * (`POST /franchise/:id/catalog/share[/preview]`). The outlet must be in
 * the caller's HQ scope.
 */
export class ShareItemsDto {
  @IsString()
  @Length(1, 64)
  businessId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SHARE_ITEMS)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  itemIds!: string[];

  /** Outlet items found as the same product that stay as they are. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ShareExclusionDto)
  exclude?: ShareExclusionDto[];
}

/**
 * ML-5: link outlets' own items to the brand items that already exist
 * (`POST /franchise/:id/catalog/match[/preview]`). Absent `businessIds` =
 * every outlet in the caller's HQ scope; ids outside it are ignored.
 */
export class MatchOutletItemsDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  @Length(1, 64, { each: true })
  businessIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => ShareExclusionDto)
  exclude?: ShareExclusionDto[];
}

export const SHARE_BLOCKER_CODES = [
  'no_access',
  'currency_mismatch',
  'local_item_not_found',
  'already_shared',
  'combo_item',
  'local_item_in_combo',
  'code_in_brand',
  'style_code_in_brand',
  'ambiguous_match',
  'match_claimed_twice',
  'code_held_elsewhere',
  'option_recipe_unmapped',
  'recipe_conflict',
  'option_map_invalid',
] as const;

export class ShareBlockerDto {
  @ApiProperty({ enum: SHARE_BLOCKER_CODES })
  code!: (typeof SHARE_BLOCKER_CODES)[number];
  message!: string;
  businessId?: string;
  itemId?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  details?: Record<string, unknown>;
}

export class ShareBrandCatalogDto {
  /** False when the share would start the brand catalog. */
  exists!: boolean;
  currency!: string;
}

export class ShareItemViewDto {
  sourceItemId!: string;
  /** The brand item's id (in a preview: provisional, minted again on apply). */
  brandItemId!: string;
  name!: string;
  categoryName!: string;
  /** True when the brand gets a new category for it. */
  newCategory!: boolean;
  variants!: number;
  @ApiProperty({ type: String, nullable: true })
  styleCode!: string | null;
  codes!: string[];
}

export class ShareLinkViewDto {
  businessId!: string;
  outletName!: string;
  localItemId!: string;
  localName!: string;
  brandItemId!: string;
  brandItemName!: string;
  @ApiProperty({ enum: ['source', 'code', 'style'] })
  matchedBy!: 'source' | 'code' | 'style';
  codes!: string[];
  /** Decimal strings: what the outlet charges now and after. */
  priceBefore!: string;
  priceAfter!: string;
  /** An outlet override keeps its own price. */
  priceKept!: boolean;
  /** The brand price policy refuses its price: it moves to the brand's. */
  priceRefused!: boolean;
  /** HSN / GST differ: the outlet takes the brand item's. */
  taxChanges!: boolean;
  recipesMoved!: number;
  /** Brand sizes the outlet didn't have (stock set up on first touch). */
  variantsAdded!: number;
  /** Outlet sizes the brand item has none of (no stock link, so dropped). */
  variantsDropped!: number;
  /** Quick groups the outlet item leaves. */
  groupsLeft!: string[];
}

export class ShareOutletViewDto {
  businessId!: string;
  name!: string;
  @ApiProperty({ enum: ['linked', 'unchanged', 'skipped'] })
  status!: 'linked' | 'unchanged' | 'skipped';
  @ApiProperty({
    enum: ['console_access', 'inactive', 'other_currency'],
    nullable: true,
  })
  reason!: 'console_access' | 'inactive' | 'other_currency' | null;
  links!: number;
}

export class ShareResponseDto {
  /** True when nothing refuses it. */
  ok!: boolean;
  brandCatalog!: ShareBrandCatalogDto;
  @ApiProperty({ type: [ShareItemViewDto] })
  items!: ShareItemViewDto[];
  @ApiProperty({ type: [ShareLinkViewDto] })
  links!: ShareLinkViewDto[];
  /** Every link (`links` lists at most 500). */
  totalLinks!: number;
  @ApiProperty({ type: [ShareOutletViewDto] })
  outlets!: ShareOutletViewDto[];
  @ApiProperty({ type: [ShareBlockerDto] })
  blockers!: ShareBlockerDto[];
  /** Match: links left for the next call (0 when done). */
  remaining!: number;
}
