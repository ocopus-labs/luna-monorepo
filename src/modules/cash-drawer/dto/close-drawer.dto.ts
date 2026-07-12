import {
  IsNumber,
  IsOptional,
  IsObject,
  IsString,
  Min,
  MaxLength,
} from 'class-validator';

export class CloseDrawerDto {
  @IsNumber()
  @Min(0)
  actualAmount: number;

  @IsOptional()
  @IsObject()
  denominations?: Record<string, number>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
