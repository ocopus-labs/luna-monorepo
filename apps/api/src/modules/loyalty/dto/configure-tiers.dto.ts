import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class TierDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name: string;

  /** Lifetime points from which the tier applies; the first tier is 0. */
  @IsInt()
  @Min(0)
  @Max(100000000)
  minPoints: number;

  /** Earn multiplier, ×0.01–×10.00. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10)
  multiplier: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  perks?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  color?: string;
}

/** The whole tier table, replaced in one write (LOYALTY_TIER_ORDER). */
export class ConfigureTiersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => TierDto)
  tiers: TierDto[];
}
