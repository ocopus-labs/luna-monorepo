import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsArray,
  ValidateNested,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ScanReceiveItemDto {
  @IsString()
  @IsNotEmpty()
  barcode: string;

  @IsNumber()
  @Min(0.001)
  @Type(() => Number)
  quantity: number;
}

export class ScanReceiveDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScanReceiveItemDto)
  items: ScanReceiveItemDto[];
}
