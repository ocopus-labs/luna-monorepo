import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** The consent categories the platform tracks (GDPR Art. 7 / ePrivacy). */
import { CONSENT_TYPES, type ConsentType } from '@ocopus/domain';
export { CONSENT_TYPES, type ConsentType };

export class ConsentChoiceDto {
  @IsIn(CONSENT_TYPES)
  type: ConsentType;

  @IsBoolean()
  granted: boolean;
}

export class RecordConsentDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConsentChoiceDto)
  consents: ConsentChoiceDto[];

  /** Privacy-policy version the user consented against; defaults server-side. */
  @IsOptional()
  @IsString()
  version?: string;
}
