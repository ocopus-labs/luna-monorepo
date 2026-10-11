import {
  IsString,
  IsNumber,
  IsInt,
  IsOptional,
  IsBoolean,
  IsObject,
  MaxLength,
  Matches,
  Min,
  Max,
} from 'class-validator';
import { IsCurrencyCode } from 'src/lib/common/decorators/is-currency-code.decorator';

export class CreatePlanDto {
  @IsString()
  @MaxLength(50)
  name: string;

  @IsString()
  @MaxLength(50)
  @Matches(/^[a-z0-9-]+$/, {
    message: 'slug must contain only lowercase letters, numbers, and hyphens',
  })
  slug: string;

  @IsString()
  @MaxLength(100)
  displayName: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsNumber()
  @Min(0)
  @Max(999999.99)
  priceMonthly: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(999999.99)
  priceYearly?: number;

  /** ISO 4217, upper case. */
  @IsOptional()
  @IsString()
  @IsCurrencyCode()
  currency?: string = 'INR';

  /** Deprecated (D6): read by nothing. Defaults to -1. */
  @IsOptional()
  @IsInt()
  maxLocations?: number;

  /** Per business; -1 = unlimited, 0 = not included. */
  @IsInt()
  @Min(-1)
  maxTeamMembers: number;

  @IsInt()
  @Min(-1)
  maxOrdersPerMonth: number;

  /**
   * Assistant messages per business per month (BE-AI-05); -1 = unlimited,
   * 0 = none. Not frozen on subscribed plans: a planning number, tuned after
   * launch. Defaults to 0.
   */
  @IsOptional()
  @IsInt()
  @Min(-1)
  aiMessagesPerPeriod?: number;

  /** Assistant messages for the whole trial on this plan. Defaults to 0. */
  @IsOptional()
  @IsInt()
  @Min(-1)
  aiTrialMessages?: number;

  /** Display-only (D7: the registry decides access). Defaults to {}. */
  @IsOptional()
  @IsObject()
  features?: Record<string, boolean>;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  dodoProductId?: string;

  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  @IsOptional()
  @IsInt()
  sortOrder?: number;
}
