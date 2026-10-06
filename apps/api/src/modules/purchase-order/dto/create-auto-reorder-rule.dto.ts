import { IsString, IsNotEmpty, IsNumber, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateAutoReorderRuleDto {
  @IsString()
  @IsNotEmpty()
  inventoryItemId: string;

  @IsNumber()
  @Min(0)
  @Type(() => Number)
  reorderPoint: number;

  @IsNumber()
  @Min(0.001)
  @Type(() => Number)
  reorderQuantity: number;
}
