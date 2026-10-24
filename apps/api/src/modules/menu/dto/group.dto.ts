import {
  IsString,
  IsOptional,
  IsArray,
  IsBoolean,
  IsNumber,
  IsIn,
  MaxLength,
  IsNotEmpty,
  Matches,
  ValidateIf,
  ValidateNested,
  ArrayMaxSize,
  IsInt,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const present = (_: object, value: unknown) => value !== undefined;
const HEX_COLOUR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export class CreateGroupDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  icon?: string;

  /** `#rgb` or `#rrggbb`. */
  @IsString()
  @IsOptional()
  @Matches(HEX_COLOUR, { message: 'color must be a hex colour like #f97316' })
  color?: string;

  /** Items of this menu; unknown ids are dropped. */
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(500)
  itemIds: string[];

  @IsNumber()
  @IsOptional()
  sortOrder?: number;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

/** A diff; `description`, `icon` and `color` clear with `null`. */
export class UpdateGroupDto {
  @Transform(trim)
  @ValidateIf(present)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  icon?: string | null;

  @IsString()
  @IsOptional()
  @Matches(HEX_COLOUR, { message: 'color must be a hex colour like #f97316' })
  color?: string | null;

  /** Items of this menu; unknown ids are dropped. */
  @ValidateIf(present)
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(500)
  itemIds?: string[];

  @ValidateIf(present)
  @IsNumber()
  sortOrder?: number;

  @ValidateIf(present)
  @IsBoolean()
  isActive?: boolean;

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

export class PosTabDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  id: string;

  @ApiProperty({ enum: ['category', 'group'] })
  @IsIn(['category', 'group'])
  type: 'category' | 'group';

  /** A category id (`type: category`) or quick-group id (`type: group`). */
  @IsString()
  @IsNotEmpty()
  referenceId: string;

  @IsNumber()
  sortOrder: number;
}

/**
 * `PUT …/menu/pos-layout`. Tabs whose category or group no longer exists are
 * dropped on save.
 */
export class SavePOSLayoutDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PosTabDto)
  @ArrayMaxSize(200)
  tabs: PosTabDto[];
}
