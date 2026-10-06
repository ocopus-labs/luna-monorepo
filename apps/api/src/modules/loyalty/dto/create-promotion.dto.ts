import { Type } from 'class-transformer';
import {
  IsString,
  IsInt,
  IsNumber,
  IsOptional,
  IsBoolean,
  IsDate,
  IsNotEmpty,
  Min,
  IsObject,
} from 'class-validator';

export class CreatePromotionDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsNotEmpty()
  type: string; // bonus_points, multiplier, free_item

  @IsOptional()
  @IsObject()
  conditions?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  bonusPoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  multiplier?: number;

  @Type(() => Date)
  @IsDate()
  startDate: Date;

  @Type(() => Date)
  @IsDate()
  endDate: Date;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}
