import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsInt,
  IsArray,
  Min,
} from 'class-validator';

export class CreateZoneDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsArray()
  polygon: [number, number][];

  @IsNumber()
  @Min(0)
  deliveryFee: number;

  @IsNumber()
  @Min(0)
  minOrderAmount: number;

  @IsInt()
  @Min(1)
  estimatedMinutes: number;
}
