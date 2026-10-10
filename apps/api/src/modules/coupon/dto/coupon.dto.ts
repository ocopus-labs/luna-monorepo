import { PartialType } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsInt,
  IsIn,
  IsDateString,
  IsArray,
  ArrayMinSize,
  MaxLength,
  Max,
  Matches,
  Min,
} from 'class-validator';

import {
  COUPON_CHANNELS,
  COUPON_DISCOUNT_TYPES as DISCOUNT_TYPES,
  COUPON_STATUSES,
} from '@ocopus/domain';
export { DISCOUNT_TYPES };

export class CreateCouponDto {
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/, {
    message: 'Code may only contain letters, numbers, hyphens and underscores',
  })
  code: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  description?: string;

  @IsIn(DISCOUNT_TYPES)
  discountType: (typeof DISCOUNT_TYPES)[number];

  /** Amount (flat) or percent (percent), to 2 dp. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000000)
  discountValue?: number;

  /** Cap for a percent coupon. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000000)
  maxDiscount?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10000000)
  minOrderValue?: number;

  @IsOptional()
  @IsBoolean()
  firstOrderOnly?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  totalRedemptionLimit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  perCustomerLimit?: number | null;

  @IsOptional()
  @IsDateString()
  validFrom?: string | null;

  @IsOptional()
  @IsDateString()
  validUntil?: string | null;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Where the code is accepted (default all: POS, QR, online). */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(COUPON_CHANNELS, { each: true })
  channels?: (typeof COUPON_CHANNELS)[number][];
}

export class UpdateCouponDto extends PartialType(CreateCouponDto) {}

export class ListCouponsQueryDto {
  @IsOptional()
  @IsIn(COUPON_STATUSES)
  status?: (typeof COUPON_STATUSES)[number];
}

export class ArchiveCouponDto {
  @IsBoolean()
  archived: boolean;
}
