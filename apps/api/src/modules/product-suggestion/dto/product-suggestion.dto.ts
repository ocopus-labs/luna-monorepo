import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** `GET …/catalog/product-suggestion?code=` and the photo copy body. */
export class ProductSuggestionCodeDto {
  /** The scanned code; only valid 8–14 digit GTINs are looked up. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code: string;
}

export class ProductSuggestionCreditDto {
  /** "Open Food Facts contributors". */
  text: string;
  /** The photo licence ("CC BY-SA"); the product data is ODbL. */
  license: string;
  /** The product's public page at the source. */
  url: string;
}

export class ProductNetQuantityDto {
  /** Plain decimal ("500", "1.5"). */
  value: string;
  @ApiProperty({ enum: ['g', 'kg', 'mg', 'ml', 'l', 'cl'] })
  unit: 'g' | 'kg' | 'mg' | 'ml' | 'l' | 'cl';
  /** "500 g". */
  text: string;
}

export class ProductSuggestionDto {
  @ApiProperty({
    enum: ['open_food_facts', 'open_beauty_facts', 'open_products_facts'],
  })
  source: 'open_food_facts' | 'open_beauty_facts' | 'open_products_facts';
  /** "Open Food Facts". */
  sourceName: string;
  name: string;
  @ApiProperty({ type: String, nullable: true })
  brand: string | null;
  /** The label's own quantity text ("400 g e"). */
  @ApiProperty({ type: String, nullable: true })
  quantity: string | null;
  @ApiProperty({ type: ProductNetQuantityDto, nullable: true })
  netQuantity: ProductNetQuantityDto | null;
  /** The most specific English category ("Instant noodles"). */
  @ApiProperty({ type: String, nullable: true })
  categoryHint: string | null;
  /** Every English category, most specific first. */
  categoryTerms: string[];
  /** The photo at the source (shown from there until the item is saved). */
  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;
  credit: ProductSuggestionCreditDto;
}

export class ProductSuggestionResponseDto {
  /** `null`: nothing found, a code we don't look up, or lookups are off. */
  @ApiProperty({ type: ProductSuggestionDto, nullable: true })
  suggestion: ProductSuggestionDto | null;
}

export class ProductSuggestionPhotoResponseDto {
  /** The photo, now in our storage (the catalog upload path). */
  url: string;
  /** What the item stores as `imageCredit`. */
  credit: string;
}
