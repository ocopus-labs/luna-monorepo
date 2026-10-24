import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsUrl,
  ValidateIf,
  MaxLength,
  ArrayMinSize,
  ArrayMaxSize,
  ArrayUnique,
  ValidateNested,
  IsInt,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { MenuTextTranslationsDto } from './menu-translations.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const present = (_: object, value: unknown) => value !== undefined;

export class CreateCategoryDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @ValidateIf((o) => o.image && !o.image.startsWith('data:'))
  @IsUrl({}, { message: 'image must be a valid URL' })
  image?: string;

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsBoolean()
  @IsOptional()
  requiresKitchen?: boolean;

  /**
   * The name and description in Hindi / Marathi (i18n PR 4). Replaces the
   * whole set; `null` removes it. Untranslated = the stored name shows.
   */
  @ValidateNested()
  @Type(() => MenuTextTranslationsDto)
  @IsOptional()
  translations?: MenuTextTranslationsDto | null;
}

/**
 * A diff: absent keys are unchanged. `description` and `image` clear with
 * `null`; `name`, `sortOrder`, `isActive` and `requiresKitchen` can't be null.
 */
export class UpdateCategoryDto {
  @Transform(trim)
  @ValidateIf(present)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name?: string;

  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(200)
  description?: string | null;

  @IsOptional()
  @ValidateIf((o) => o.image && !o.image.startsWith('data:'))
  @IsUrl({}, { message: 'image must be a valid URL' })
  image?: string | null;

  @ValidateIf(present)
  @IsNumber()
  sortOrder?: number;

  @ValidateIf(present)
  @IsBoolean()
  isActive?: boolean;

  @ValidateIf(present)
  @IsBoolean()
  requiresKitchen?: boolean;

  /**
   * The name and description in Hindi / Marathi (i18n PR 4). Replaces the
   * whole set; `null` removes it. Untranslated = the stored name shows.
   */
  @ValidateNested()
  @Type(() => MenuTextTranslationsDto)
  @IsOptional()
  translations?: MenuTextTranslationsDto | null;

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

/**
 * `POST …/menu/categories/reorder`: category ids in their new order. Ids
 * left out keep their relative order after the listed ones.
 */
export class ReorderCategoriesDto {
  @IsString({ each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  categoryIds: string[];
}
