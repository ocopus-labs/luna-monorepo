import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsInt,
  IsArray,
  ValidateNested,
  MaxLength,
  Min,
  Max,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import {
  CATALOG_MAX_PRICE,
  CATALOG_PRICE_RULES,
  IsMoneyPrecision,
} from './menu-item.dto';
import { MenuNameTranslationsDto } from './menu-translations.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const present = (_: object, value: unknown) => value !== undefined;

export class ModifierGroupOptionDto {
  /**
   * The option's id. Send it back unchanged when editing; the server keeps an
   * existing option's id (matched by id, else by name) and mints one for a
   * new option (BE-04).
   */
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(100)
  id?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsNumber(CATALOG_PRICE_RULES)
  @IsMoneyPrecision()
  @Min(0)
  @Max(CATALOG_MAX_PRICE)
  price: number;

  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;

  /** `false` marks the option sold out: orders carrying it are refused. */
  @IsBoolean()
  @IsOptional()
  isAvailable?: boolean;

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  /** The name in Hindi / Marathi (i18n PR 4); `null` removes it. */
  @ValidateNested()
  @Type(() => MenuNameTranslationsDto)
  @IsOptional()
  translations?: MenuNameTranslationsDto | null;
}

export class CreateModifierGroupDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsBoolean()
  @IsOptional()
  required?: boolean;

  @IsBoolean()
  @IsOptional()
  multiSelect?: boolean;

  @IsInt()
  @IsOptional()
  @Min(0)
  minSelections?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
  maxSelections?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ModifierGroupOptionDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  options: ModifierGroupOptionDto[];

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  /** The name in Hindi / Marathi (i18n PR 4); `null` removes it. */
  @ValidateNested()
  @Type(() => MenuNameTranslationsDto)
  @IsOptional()
  translations?: MenuNameTranslationsDto | null;
}

/**
 * A diff: absent keys are unchanged. `minSelections`/`maxSelections` clear
 * with `null`; the rest can't be null. `options` replaces the list: send
 * existing options with their `id` (BE-04); an option left out is removed.
 */
export class UpdateModifierGroupDto {
  @Transform(trim)
  @ValidateIf(present)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ValidateIf(present)
  @IsBoolean()
  required?: boolean;

  @ValidateIf(present)
  @IsBoolean()
  multiSelect?: boolean;

  @IsInt()
  @IsOptional()
  @Min(0)
  minSelections?: number | null;

  @IsInt()
  @IsOptional()
  @Min(1)
  maxSelections?: number | null;

  @ValidateIf(present)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ModifierGroupOptionDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  options?: ModifierGroupOptionDto[];

  @ValidateIf(present)
  @IsNumber()
  sortOrder?: number;

  /** The name in Hindi / Marathi (i18n PR 4); `null` removes it. */
  @ValidateNested()
  @Type(() => MenuNameTranslationsDto)
  @IsOptional()
  translations?: MenuNameTranslationsDto | null;

  /**
   * CAT-3: the `version` the editor loaded. A newer stored version is a 409
   * `CATALOG_VERSION_CONFLICT` and nothing is written. Absent = last writer
   * wins for this row (older clients).
   */
  @IsInt()
  @Min(1)
  @IsOptional()
  expectedVersion?: number;
}
