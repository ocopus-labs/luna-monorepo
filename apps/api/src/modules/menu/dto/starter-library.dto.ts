import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { STARTER_LIBRARY_MAX_ITEMS } from '@ocopus/domain';
import {
  CATALOG_MAX_PRICE,
  CATALOG_PRICE_RULES,
  IsMoneyPrecision,
} from './menu-item.dto';

/**
 * One pick from the starter library: its id and, optionally, the selling
 * price. Never an HSN, a rate or a name: the server takes those from
 * `@ocopus/domain` (RX-71). No price = created at ₹0 and hidden ("needs a
 * price").
 */
export class StarterLibraryPickDto {
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z]+\.[a-z0-9-]+$/)
  id: string;

  @IsOptional()
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price?: number | null;
}

/** `POST …/menu/starter-library`. */
export class AddStarterItemsDto {
  @ValidateNested({ each: true })
  @Type(() => StarterLibraryPickDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(STARTER_LIBRARY_MAX_ITEMS)
  items: StarterLibraryPickDto[];
}

export class StarterLibraryResultDto {
  message: string;
  /** The library version the items were made from. */
  version: number;
  categoriesCreated: number;
  itemsCreated: number;
  /** Created without a price: ₹0 and hidden until priced. */
  needsPrice: number;
  /** Already in the catalog by name, so not added again. */
  skipped: number;
  variantsCreated: number;
}
