import {
  IsString,
  IsNotEmpty,
  IsOptional,
  MinLength,
  MaxLength,
  IsObject,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FranchiseSettingsDto } from './franchise-settings.dto';

export class CreateFranchiseDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  logo?: string;

  /** Brand defaults: the allowlist in `FranchiseSettingsDto` only (B3). */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => FranchiseSettingsDto)
  settings?: FranchiseSettingsDto;

  @IsObject()
  @IsOptional()
  branding?: Record<string, unknown>;
}
