import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { LOCKABLE_FIELDS, PRICE_POLICIES } from 'src/modules/catalog';
import { MenuResponseDto } from 'src/modules/menu';

/** CAT-8: create the brand catalog (`POST /franchise/:id/catalog`). */
export class CreateBrandCatalogDto {
  /** ISO 4217. Brand prices apply only at member outlets in this currency. */
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Za-z]{3}$/)
  currency!: string;
}

/** CAT-8: the brand's override policy (`PATCH /franchise/:id/catalog/policy`). */
export class UpdateBrandPolicyDto {
  @ApiPropertyOptional({ enum: PRICE_POLICIES })
  @IsOptional()
  @IsIn(PRICE_POLICIES)
  pricePolicy?: (typeof PRICE_POLICIES)[number];

  /** Allowed % either side of the brand price; required for `band`. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  priceBandPct?: number | null;

  @ApiPropertyOptional({ enum: LOCKABLE_FIELDS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LOCKABLE_FIELDS.length)
  @IsIn(LOCKABLE_FIELDS, { each: true })
  lockedFields?: string[];
}

export class BrandCatalogInfoDto {
  id!: string;
  franchiseId!: string;
  currency!: string;
  @ApiProperty({ enum: PRICE_POLICIES })
  pricePolicy!: (typeof PRICE_POLICIES)[number];
  /** Decimal string (e.g. "10.00"); null unless `band`. */
  @ApiProperty({ type: String, nullable: true })
  priceBandPct!: string | null;
  @ApiProperty({ enum: LOCKABLE_FIELDS, isArray: true })
  lockedFields!: string[];
}

export class BrandCatalogResponseDto {
  catalog!: BrandCatalogInfoDto;
  /** The brand rows as a menu (ids shared by every member outlet). */
  menu!: MenuResponseDto;
}

export class BrandCatalogCreatedResponseDto {
  message!: string;
  catalog!: BrandCatalogInfoDto;
}

export class BrandPolicyResponseDto {
  catalog!: BrandCatalogInfoDto;
  /** Outlets whose overrides the new policy cleared (their revision moved). */
  outletsUpdated!: number;
}
