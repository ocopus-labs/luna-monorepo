import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  PROMOTION_KINDS,
  PROMOTION_SCOPES,
  type PromotionKind,
  type PromotionScope,
} from '@ocopus/domain';
import { ScheduledPromotionRuleDto } from 'src/lib/promotions';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What a scheme matches. All empty = every line. */
export class SchemeTargetInputDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  categoryIds?: string[];

  /** Items (a clothing style is an item with variants). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  menuItemIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  variantIds?: string[];
}

export class SchemeTierInputDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minSubtotal: number;

  @IsIn(['percentage', 'fixed'])
  type: 'percentage' | 'fixed';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  value: number;
}

/**
 * A scheme as Settings › Promotions (or brand HQ) sends it. The figures a
 * kind needs are checked by `promotionRuleProblem` (400 `PROMOTION_INVALID`
 * with the field to fix); the window is local time in the business's zone.
 */
export class CreateSchemeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @ApiProperty({ enum: PROMOTION_KINDS })
  @IsIn(PROMOTION_KINDS)
  kind: PromotionKind;

  @IsOptional()
  @ValidateNested()
  @Type(() => SchemeTargetInputDto)
  target?: SchemeTargetInputDto;

  /** `percent_off`: percent (≤ 100); `amount_off`: amount off each unit. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  value?: number;

  /** `buy_x_get_y`: units to buy. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  buyQty?: number;

  /** `buy_x_get_y`: units at `getPercent` off. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  getQty?: number;

  /** `buy_x_get_y`: percent off the "get" units (default 100 = free). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  getPercent?: number;

  /** `n_for_price`: units in a set. */
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(100)
  bundleQty?: number;

  /** `n_for_price`: the set's price. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  bundlePrice?: number;

  /** `bill_tier`: up to ten tiers. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => SchemeTierInputDto)
  tiers?: SchemeTierInputDto[];

  /** Combines with other schemes (default: no). */
  @IsOptional()
  @IsBoolean()
  stackable?: boolean;

  /** Higher wins a tie (default 0). */
  @IsOptional()
  @IsInt()
  @Min(-100)
  @Max(100)
  priority?: number;

  /** `YYYY-MM-DD`, inclusive; null = from now on. */
  @IsOptional()
  @Matches(DATE)
  startsOn?: string | null;

  /** `YYYY-MM-DD`, inclusive; null = no end. */
  @IsOptional()
  @Matches(DATE)
  endsOn?: string | null;

  /** Days it runs, 0 = Sunday … 6 = Saturday; empty = every day. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  days?: number[];

  /** `HH:MM`; null = all day. */
  @IsOptional()
  @Matches(TIME)
  fromTime?: string | null;

  /** `HH:MM`, exclusive; before `fromTime` = past midnight. */
  @IsOptional()
  @Matches(TIME)
  toTime?: string | null;

  /** Switched on (default) or paused. */
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateSchemeDto extends PartialType(CreateSchemeDto) {}

/** A scheme as the list and the editor show it. */
/** RX-22: the name of one thing a scheme targets (lists only). */
export class SchemeTargetLabelDto {
  @ApiProperty({ enum: ['category', 'item', 'variant'] })
  kind: 'category' | 'item' | 'variant';
  id: string;
  /** Category or item name; a variant is "Item · M / Blue". */
  name: string;
  /** Items: the style code; variants: the SKU. */
  hint?: string;
}

export class SchemeDto extends ScheduledPromotionRuleDto {
  /** `outlet`: this business's own; `brand`: set by franchise HQ. */
  @ApiProperty({ enum: PROMOTION_SCOPES })
  scope: PromotionScope;
  /** The caller may change it here (outlet schemes at the outlet; brand schemes at HQ). */
  editable: boolean;
  active: boolean;
  version: number;
  updatedAt: string;
  /**
   * RX-22 (lists): the names of the target's ids still in the catalog, in
   * the target's order; an id missing here is no longer in the catalog.
   */
  targetLabels?: SchemeTargetLabelDto[];
}

/** QA HQ-1: a store of the brand that has Promotions off. */
export class PromotionsOffOutletDto {
  businessId: string;
  name: string;
  /** For the outlet's URL (`/{type}/{slug}/settings/features`). */
  type: string;
  slug: string;
  /**
   * The caller is the outlet's owner through HQ (a company outlet of the
   * franchise owner), so it can turn Promotions on there itself.
   */
  canEnable: boolean;
}

/**
 * QA HQ-1 (brand lists only): brand schemes apply only at outlets with
 * Promotions on. Counted over the caller's active stores of the brand
 * (`hqScope`; warehouses never sell).
 */
export class BrandPromotionsReachDto {
  /** Active stores of the brand in the caller's scope. */
  brandStores: number;
  /** Those with Promotions off, by name. */
  promotionsOff: PromotionsOffOutletDto[];
}

export class SchemeListResponseDto {
  promotions: SchemeDto[];
  /** QA HQ-1: brand lists only; where the brand's schemes don't apply. */
  reach?: BrandPromotionsReachDto;
}

export class SchemeResponseDto {
  promotion: SchemeDto;
}

// ── RX-22: the offers report ───────────────────────────────────────────

/** `period` presets, read on the business's (each outlet's) own clock. */
export const OFFER_REPORT_PERIODS = [
  'today',
  'yesterday',
  'week',
  'month',
  'quarter',
] as const;

export class OfferReportQueryDto {
  @ApiProperty({ enum: OFFER_REPORT_PERIODS, required: false })
  @IsOptional()
  @IsIn(OFFER_REPORT_PERIODS)
  period?: (typeof OFFER_REPORT_PERIODS)[number];
  /** Local `YYYY-MM-DD` (with `to`); overrides `period`. */
  @IsOptional()
  @Matches(DATE)
  from?: string;
  @IsOptional()
  @Matches(DATE)
  to?: string;
}

/** One outlet's figures for a scheme (HQ). */
export class OfferReportOutletDto {
  businessId: string;
  name: string;
  bills: number;
  units: number;
  /** What the scheme took off. Null without revenue visibility. */
  discount: number | null;
  /** What the lines it applied to sold for, after schemes. Null without revenue visibility. */
  sales: number | null;
}

/** One scheme's performance in one currency. */
export class OfferReportRowDto {
  promotionId: string;
  /** Its name on the latest bill that used it. */
  name: string;
  /** `brand` when the brand's HQ set it, else `outlet`. */
  @ApiProperty({ enum: PROMOTION_SCOPES })
  scope: PromotionScope;
  /** Invoices it applied to. */
  bills: number;
  /** Units on the lines it applied to. */
  units: number;
  discount: number | null;
  sales: number | null;
  /** HQ only: per outlet, most discount first. */
  outlets?: OfferReportOutletDto[];
}

export class OfferReportCurrencyDto {
  currency: string;
  rows: OfferReportRowDto[];
  /** Σ every scheme's discount (bills and sales don't add up: a bill can use two). */
  discount: number | null;
}

export class OfferReportOutletNameDto {
  businessId: string;
  name: string;
}

export class OfferReportDto {
  /** The local dates read (the business's; at HQ the range asked for). */
  from: string;
  to: string;
  asOf: string;
  /** False: money fields are null (the caller may not see revenue). */
  money: boolean;
  currencies: OfferReportCurrencyDto[];
  /** HQ: outlets left out because they aren't on Enterprise (names only). */
  notCovered?: OfferReportOutletNameDto[];
}

export class OfferReportResponseDto {
  report: OfferReportDto;
}
