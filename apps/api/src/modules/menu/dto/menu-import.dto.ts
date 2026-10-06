import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MENU_TEMPLATES } from '../config/menu-templates';
import {
  CATALOG_MAX_PRICE,
  CATALOG_PRICE_RULES,
  IsMoneyPrecision,
} from './menu-item.dto';

/** `POST …/menu/seed-template`: a starter menu by template key. */
export class SeedMenuTemplateDto {
  @IsString()
  @IsIn(Object.keys(MENU_TEMPLATES))
  template: string;
}

export class MenuImportItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price: number;

  /** Category name; created when it doesn't exist (case-insensitive match). */
  @IsString()
  @MaxLength(100)
  category: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}

/** `POST …/menu/import`: items from a CSV/sheet. */
export class MenuImportDto {
  @ValidateNested({ each: true })
  @Type(() => MenuImportItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  items: MenuImportItemDto[];
}
