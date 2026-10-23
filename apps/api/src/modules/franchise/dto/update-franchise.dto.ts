import {
  IsString,
  IsOptional,
  MinLength,
  MaxLength,
  IsObject,
  IsIn,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FranchiseSettingsDto } from './franchise-settings.dto';
import { FRANCHISE_STATUSES } from '@ocopus/domain';

export class UpdateFranchiseDto {
  @IsString()
  @IsOptional()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsString()
  @IsOptional()
  logo?: string;

  @IsString()
  @IsOptional()
  @IsIn(FRANCHISE_STATUSES)
  status?: string;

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
