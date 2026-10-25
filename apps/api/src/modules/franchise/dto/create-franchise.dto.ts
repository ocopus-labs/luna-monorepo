import {
  IsString,
  IsNotEmpty,
  IsOptional,
  MinLength,
  MaxLength,
  IsObject,
  IsBoolean,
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

  /**
   * RX-35: start the brand as a draft (`incomplete`), so the create wizard
   * can resume; finish it with `POST /franchise/:id/complete` once it has an
   * outlet.
   */
  @IsOptional()
  @IsBoolean()
  draft?: boolean;
}
