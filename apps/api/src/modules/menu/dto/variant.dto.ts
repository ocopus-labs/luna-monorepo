import {
  ArrayMaxSize,
  ArrayMinSize,
  IsIn,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  CATALOG_MAX_PRICE,
  CATALOG_PRICE_RULES,
  IsMoneyPrecision,
} from './menu-item.dto';

/** CAT-9 limits: a clothing style is ~12 SKUs; 3 axes, 200 SKUs is generous. */
export const VARIANT_LIMITS = {
  axes: 3,
  variants: 200,
  valueLength: 60,
  codeLength: 64,
} as const;

/** An axis key: lower-case, stable, used as the values' key. */
export const VARIANT_AXIS_KEY = /^[a-z][a-z0-9_]{0,31}$/;

const present = (_: object, value: unknown) => value !== undefined;
const notNull = (_: object, value: unknown) =>
  value !== undefined && value !== null;

export class VariantAxisDto {
  @IsString()
  @Matches(VARIANT_AXIS_KEY, {
    message: 'key must be lower-case letters, digits or _ (e.g. size, colour)',
  })
  key: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  label: string;
}

/** The fields a variant edit may set (shared by the set and patch bodies). */
export class VariantFieldsDto {
  /** Absolute unit price; `null` = the item's price. */
  @ApiProperty({ type: Number, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price?: number | null;

  /** Per-unit MRP; `null` or 0 = the item's MRP (0 never lifts its ceiling). */
  @ApiProperty({ type: Number, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  mrp?: number | null;

  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(VARIANT_LIMITS.codeLength)
  sku?: string | null;

  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(VARIANT_LIMITS.codeLength)
  barcode?: string | null;

  /** `EAN13` (check digit verified), `CODE128`, … */
  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(20)
  barcodeFormat?: string | null;

  @ApiProperty({ type: Boolean, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsBoolean()
  isAvailable?: boolean | null;

  @ValidateIf(present)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  sortOrder?: number;
}

export class VariantInputDto extends VariantFieldsDto {
  /** An existing variant's id (kept); absent = a new variant. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  /** Axis key → value; exactly one value for every axis. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  @IsObject()
  values: Record<string, string>;

  /** The variant `version` the editor loaded (409 when it moved). */
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/**
 * CAT-9 `PUT …/menu/items/:itemId/variants`: the item's whole variant set
 * (the matrix editor saves it at once). Variants named by `id` are kept and
 * updated, new ones get an id, missing ones are removed. `axes: []` with
 * `variants: []` turns the item back into a plain one.
 */
export class SetItemVariantsDto {
  @IsArray()
  @ArrayMaxSize(VARIANT_LIMITS.axes)
  @ValidateNested({ each: true })
  @Type(() => VariantAxisDto)
  axes: VariantAxisDto[];

  @IsArray()
  @ArrayMaxSize(VARIANT_LIMITS.variants)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants: VariantInputDto[];

  /** The item `version` the editor loaded (409 when it moved). */
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** CAT-9 `PATCH …/menu/items/:itemId/variants/:variantId`. */
export class UpdateVariantDto extends VariantFieldsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** CAT-9 `GET …/catalog/lookup?code=`. */
export class CatalogLookupQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(VARIANT_LIMITS.codeLength)
  code: string;
}

/** RX-17: `GET …/menu/changes?since=<revision>`. */
export class MenuChangesQueryDto {
  /** The revision the device holds the menu at. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  since: number;
}

/** RX-13: one axis of the generator, with its values (`['S','M','L']`). */
export class GenerateAxisDto extends VariantAxisDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(VARIANT_LIMITS.valueLength, { each: true })
  values: string[];
}

export const GENERATE_BARCODE_MODES = ['internal', 'none'] as const;
export type GenerateBarcodeMode = (typeof GENERATE_BARCODE_MODES)[number];

/**
 * RX-13 `POST …/menu/items/:itemId/variants/generate`: add every missing
 * combination of the axes' values (existing ones are kept as they are).
 */
export class GenerateVariantsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VARIANT_LIMITS.axes)
  @ValidateNested({ each: true })
  @Type(() => GenerateAxisDto)
  axes: GenerateAxisDto[];

  /**
   * SKU pattern: `{style}` and `{<axis key>}` tokens plus literal text
   * (`{style}-{colour}-{size}`). Absent = the style, then each axis, joined
   * by `-`; `null` = no SKUs.
   */
  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(80)
  skuPattern?: string | null;

  /** `internal` = in-store EAN-13 (`20…` + check digit); `none` = no barcodes. */
  @ApiProperty({ enum: GENERATE_BARCODE_MODES })
  @IsIn(GENERATE_BARCODE_MODES)
  barcode: GenerateBarcodeMode;

  /**
   * A code scanned off the product: the first new variant (in matrix order)
   * carries it instead of an internal one. Must be unused in the catalog
   * (409 `VARIANT_GEN_CODE_CLASH`).
   */
  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(VARIANT_LIMITS.codeLength)
  firstBarcode?: string | null;

  /** The style code; also saved on the item. Absent/`null` = the item's; '' clears it. */
  @ApiProperty({ type: String, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(40)
  styleCode?: string | null;

  /** Each new variant's price; absent/`null` = the item's. */
  @ApiProperty({ type: Number, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price?: number | null;

  /** Each new variant's MRP; absent, `null` or 0 = the item's. */
  @ApiProperty({ type: Number, required: false, nullable: true })
  @ValidateIf(notNull)
  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  mrp?: number | null;

  /**
   * Give each new variant (and any variant without one) its own stock item
   * (`kind: retail`, counted in pieces, SKU = the variant's) and a stock
   * link (1 pc), in the same transaction. Needs the `inventory` feature.
   */
  @IsOptional()
  @IsBoolean()
  stockLink?: boolean;

  /** The item `version` the editor loaded (409 when it moved). */
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
