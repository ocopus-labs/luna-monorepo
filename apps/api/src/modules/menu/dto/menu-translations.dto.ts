import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { MENU_TRANSLATION_LIMITS } from '@ocopus/domain';

/**
 * The multilingual menu (i18n PR 4, plan §5): a name (and, on items and
 * categories, a description) in Hindi and Marathi. Untranslated fields fall
 * back to the stored English name. The service normalises with the domain's
 * `normaliseMenuTranslations` before storing. Never read by pricing.
 */
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class MenuTextTranslationDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MENU_TRANSLATION_LIMITS.name)
  name: string;

  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(MENU_TRANSLATION_LIMITS.description)
  description?: string;
}

/** `{ hi?: { name, description? }, mr?: … }` on items and categories. */
export class MenuTextTranslationsDto {
  @ValidateNested()
  @Type(() => MenuTextTranslationDto)
  @IsOptional()
  hi?: MenuTextTranslationDto;

  @ValidateNested()
  @Type(() => MenuTextTranslationDto)
  @IsOptional()
  mr?: MenuTextTranslationDto;
}

export class MenuNameTranslationDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MENU_TRANSLATION_LIMITS.optionName)
  name: string;
}

/** `{ hi?: { name }, mr?: … }` on modifier groups and options. */
export class MenuNameTranslationsDto {
  @ValidateNested()
  @Type(() => MenuNameTranslationDto)
  @IsOptional()
  hi?: MenuNameTranslationDto;

  @ValidateNested()
  @Type(() => MenuNameTranslationDto)
  @IsOptional()
  mr?: MenuNameTranslationDto;
}
