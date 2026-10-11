import {
  IsString,
  IsArray,
  IsDateString,
  MaxLength,
  MinLength,
  ArrayMinSize,
  IsIn,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { VALID_SCOPES, VALID_PERMISSIONS } from '../interfaces';

export class CreateApiKeyDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsIn(VALID_SCOPES as unknown as string[], { each: true })
  scopes: string[];

  @IsArray()
  @IsIn(VALID_PERMISSIONS as unknown as string[], { each: true })
  permissions: string[];

  /**
   * Required (BE-KEY-14, D13): in the future and at most a year away. The
   * service refuses anything else with `API_KEY_EXPIRY_INVALID`.
   */
  @IsDateString()
  expiresAt: string;
}

/** Give a key minted before expiry was required an end date, or bring one forward. */
export class UpdateApiKeyExpiryDto {
  @IsDateString()
  expiresAt: string;
}
