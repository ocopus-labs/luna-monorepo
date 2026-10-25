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
export class SchemeDto extends ScheduledPromotionRuleDto {
  /** `outlet`: this business's own; `brand`: set by franchise HQ. */
  @ApiProperty({ enum: PROMOTION_SCOPES })
  scope: PromotionScope;
  /** The caller may change it here (outlet schemes at the outlet; brand schemes at HQ). */
  editable: boolean;
  active: boolean;
  version: number;
  updatedAt: string;
}

export class SchemeListResponseDto {
  promotions: SchemeDto[];
}

export class SchemeResponseDto {
  promotion: SchemeDto;
}
