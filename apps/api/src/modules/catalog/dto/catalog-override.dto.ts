import { ApiPropertyOptional } from '@nestjs/swagger';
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
