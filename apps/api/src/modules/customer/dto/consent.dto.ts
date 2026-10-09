import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { CONSENT_CHANNELS, CONSENT_STAFF_SOURCES } from '@ocopus/domain';

export class RecordCustomerConsentDto {
  /** Only `email` is accepted at launch (422 `CONSENT_CHANNEL_UNAVAILABLE`). */
  @IsIn([...CONSENT_CHANNELS])
  channel: (typeof CONSENT_CHANNELS)[number];

  @IsIn(['granted', 'withdrawn'])
  state: 'granted' | 'withdrawn';

  /** How the customer told you. Required to grant. */
  @IsOptional()
  @IsIn([...CONSENT_STAFF_SOURCES])
  source?: (typeof CONSENT_STAFF_SOURCES)[number];

  /**
   * The customer agreed to the notice shown, by a clear affirmative action.
   * Required to grant (422 `CONSENT_ATTESTATION_REQUIRED`).
   */
  @IsOptional()
  @IsBoolean()
  attestation?: boolean;

  /** The notice version the manager showed (the server stamps its own). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  noticeVersion?: string;
}
