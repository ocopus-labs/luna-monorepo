import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsArray,
  ValidateNested,
  ArrayMinSize,
  IsOptional,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ReceiveItemDto {
  @IsString()
  @IsNotEmpty()
  purchaseOrderItemId: string;

  @IsNumber()
  @Min(0.001)
  @Type(() => Number)
  receivedQuantity: number;
}

export class ReceiveItemsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReceiveItemDto)
  items: ReceiveItemDto[];

  /** A retry with the same key returns the PO without receiving twice (BE-INV-01). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;
}
