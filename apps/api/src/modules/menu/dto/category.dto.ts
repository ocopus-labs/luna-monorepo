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
} from 'class-validator';
import { Transform } from 'class-transformer';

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
