import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LOCKABLE_FIELDS, PRICE_POLICIES } from '../catalog-policy';
import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

/**
 * CAT-8a: an outlet's override of a brand item or option
 * (`PUT …/catalog/overrides/:kind/:id`). Partial: an absent key keeps the
 * stored override, `null` clears it back to the brand's value. Checked
 * against the brand's policy (price band / lock, locked fields);
 * availability is always the outlet's.
 */
export class SetCatalogOverrideDto {
  /** The outlet's price, in the brand catalog's currency (≤ 4 decimals). */
  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  // Decimals are checked by the service (`overridePriceOf`: float noise is
  // the value it stands for, a real 5th decimal is a 400).
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(9_999_999_999)
  price?: number | null;

  @ApiPropertyOptional({ type: Boolean, nullable: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean | null;

  /** Hidden at this outlet: absent from its menu and refused at order time. */
  @IsOptional()
  @IsBoolean()
  hidden?: boolean;

  @ApiPropertyOptional({ type: Number, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  sortOrder?: number | null;
}

export class CatalogOverrideResponseDto {
  message!: string;
  /** The outlet's catalog revision after the change (null: nothing changed). */
  @ApiPropertyOptional({ type: Number, nullable: true })
  revision!: number | null;
}

/** RX-40: the brand's override policy as an outlet sees it. */
export class OutletBrandCatalogPolicyDto {
  @ApiProperty({ enum: PRICE_POLICIES })
  pricePolicy!: (typeof PRICE_POLICIES)[number];
  /** Decimal string (e.g. "10.00"); null unless `band`. */
  @ApiProperty({ type: String, nullable: true })
  priceBandPct!: string | null;
  @ApiProperty({ enum: LOCKABLE_FIELDS, isArray: true })
  lockedFields!: string[];
}

export class OutletBrandCatalogHiddenItemDto {
  id!: string;
  name!: string;
}

/** RX-40: the outlet's brand catalog (`GET …/catalog/overrides`). */
export class OutletBrandCatalogDto {
  franchiseId!: string;
  brandName!: string;
  currency!: string;
  policy!: OutletBrandCatalogPolicyDto;
  /** Live brand items this outlet reads (its "Brand item" chips). */
  itemIds!: string[];
  /** Brand items this outlet hid (absent from its menu). */
  hidden!: OutletBrandCatalogHiddenItemDto[];
}

export class OutletBrandCatalogResponseDto {
  /** null: this business reads no brand catalog. */
  @ApiProperty({ type: OutletBrandCatalogDto, nullable: true })
  brand!: OutletBrandCatalogDto | null;
}

export class OutletBrandCatalogBandDto {
  /** Decimal strings, inclusive. */
  min!: string;
  max!: string;
}

export class OutletBrandCatalogVariantDto {
  id!: string;
  /** Decimal string: the brand price (the variant's own, else its item's). */
  brandPrice!: string;
  @ApiProperty({ type: String, nullable: true })
  mrp!: string | null;
  /** The outlet's price; null = the brand price. */
  @ApiProperty({ type: String, nullable: true })
  price!: string | null;
  @ApiProperty({ type: Boolean, nullable: true })
  isAvailable!: boolean | null;
  hidden!: boolean;
  @ApiProperty({ type: OutletBrandCatalogBandDto, nullable: true })
  band!: OutletBrandCatalogBandDto | null;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  values!: Record<string, string>;
  @ApiProperty({ type: String, nullable: true })
  sku!: string | null;
  @ApiProperty({ type: String, nullable: true })
  barcode!: string | null;
}

/** RX-40: one brand item at this outlet (`GET …/catalog/overrides/items/:itemId`). */
export class OutletBrandCatalogItemDto {
  id!: string;
  name!: string;
  brandPrice!: string;
  @ApiProperty({ type: String, nullable: true })
  mrp!: string | null;
  @ApiProperty({ type: String, nullable: true })
  price!: string | null;
  @ApiProperty({ type: Boolean, nullable: true })
  isAvailable!: boolean | null;
  hidden!: boolean;
  @ApiProperty({ type: OutletBrandCatalogBandDto, nullable: true })
  band!: OutletBrandCatalogBandDto | null;
  @ApiProperty({ type: String, nullable: true })
  sku!: string | null;
  @ApiProperty({ type: String, nullable: true })
  barcode!: string | null;
  policy!: OutletBrandCatalogPolicyDto;
  variants!: OutletBrandCatalogVariantDto[];
}
