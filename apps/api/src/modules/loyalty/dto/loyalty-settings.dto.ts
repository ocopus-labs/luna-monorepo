import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class TierThresholdsDto {
  @IsNumber()
  @Min(1)
  silver: number;

  @IsNumber()
  @Min(1)
  gold: number;

  @IsNumber()
  @Min(1)
  platinum: number;
}

/**
 * Multipliers and the earn rate feed `computeEarnPoints`, which is exact only
 * for values with a few decimal places; cap the precision (and the range) so
 * a stray float like 1.2500000001 can't reach the money path.
 */
const RATE_PRECISION = { maxDecimalPlaces: 4 } as const;

export class TierMultipliersDto {
  @IsNumber(RATE_PRECISION)
  @Min(1)
  @Max(10)
  bronze: number;

  @IsNumber(RATE_PRECISION)
  @Min(1)
  @Max(10)
  silver: number;

  @IsNumber(RATE_PRECISION)
  @Min(1)
  @Max(10)
  gold: number;

  @IsNumber(RATE_PRECISION)
  @Min(1)
  @Max(10)
  platinum: number;
}

export class UpdateLoyaltySettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsNumber(RATE_PRECISION)
  @Min(0)
  @Max(10000)
  pointsPerUnit?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  redemptionRate?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  minimumRedemption?: number;

  /** Days until earned points expire; null disables expiry. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  pointsExpiryDays?: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => TierThresholdsDto)
  tiers?: TierThresholdsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => TierMultipliersDto)
  tierMultipliers?: TierMultipliersDto;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
