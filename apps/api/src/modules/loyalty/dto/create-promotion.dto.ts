import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LOYALTY_PROMOTION_TYPES } from '@ocopus/domain';

export class PromotionConditionsDto {
  /** Only orders whose earn base is at least this amount. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  minOrderAmount?: number;
}

export class CreatePromotionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  /** `bonus_points` or `multiplier` (`free_item` is hidden, D13). */
  @IsIn(LOYALTY_PROMOTION_TYPES)
  type: (typeof LOYALTY_PROMOTION_TYPES)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => PromotionConditionsDto)
  conditions?: PromotionConditionsDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  bonusPoints?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1.01)
  @Max(10)
  multiplier?: number;

  /** First day (`YYYY-MM-DD`, business timezone) or an ISO instant. */
  @IsDateString()
  startDate: string;

  /** Last day, inclusive (`YYYY-MM-DD`, business timezone) or an ISO instant. */
  @IsDateString()
  endDate: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdatePromotionDto extends PartialType(CreatePromotionDto) {}

export class LoyaltyOverviewQueryDto {
  /** First day of the period (`YYYY-MM-DD`, business timezone). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  /** Last day of the period, inclusive. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}
