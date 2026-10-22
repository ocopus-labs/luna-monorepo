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

/**
 * The earn and redemption rates feed exact decimal arithmetic; cap the
 * precision (and the range) so a stray float can't reach the money path
 * (BE-CUS-33).
 */
const RATE_PRECISION = { maxDecimalPlaces: 4 } as const;

export class LoyaltyRedemptionSettingsDto {
  /** "Let customers pay with points" at the till. */
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  /** Most of the bill (after discount) points may pay, in percent. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  maxPctOfBill?: number;

  /** One redemption per customer per business-timezone day. */
  @IsOptional()
  @IsBoolean()
  oncePerDay?: boolean;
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

  /** Currency value of one point (0–100, ≤ 4 dp). */
  @IsOptional()
  @IsNumber(RATE_PRECISION)
  @Min(0)
  @Max(100)
  redemptionRate?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  minimumRedemption?: number;

  /** Days until earned points expire; null disables expiry. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  pointsExpiryDays?: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => LoyaltyRedemptionSettingsDto)
  redemption?: LoyaltyRedemptionSettingsDto;

  /** "Show points on guest pages" (CX13). Display only. */
  @IsOptional()
  @IsBoolean()
  showOnGuestPages?: boolean;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
