import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CAMPAIGN_BODY_MAX,
  CAMPAIGN_CHANNELS,
  CAMPAIGN_DAILY_CAP_MAX,
  CAMPAIGN_FREQUENCY_CAP_LIMITS,
  CAMPAIGN_NAME_MAX,
  CAMPAIGN_SUBJECT_MAX,
} from '@ocopus/domain';

/** A draft campaign (§5.7). Sending and scheduling are `POST …/:id/send`. */
export class CreateCampaignDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(CAMPAIGN_NAME_MAX)
  name: string;

  /** Omit for all active customers. */
  @IsOptional()
  @IsUUID()
  segmentId?: string;

  /** `email` only at launch; others are refused with CAMPAIGN_CHANNEL_UNAVAILABLE. */
  @IsOptional()
  @IsIn([...CAMPAIGN_CHANNELS])
  channel?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(CAMPAIGN_SUBJECT_MAX)
  subject: string;

  /** Plain text with light markdown: paragraphs, **bold**, [links](https://…). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(CAMPAIGN_BODY_MAX)
  body: string;
}

/** The audience breakdown for "all active customers" or a segment. */
export class CampaignAudienceDto {
  @IsOptional()
  @IsUUID()
  segmentId?: string;
}

/** Render the message exactly as it will be sent, with the fixed footer. */
export class RenderCampaignDto {
  @IsString()
  @MaxLength(CAMPAIGN_SUBJECT_MAX)
  subject: string;

  @IsString()
  @MaxLength(CAMPAIGN_BODY_MAX)
  body: string;
}

/**
 * Send now, or schedule. One attempt key per click of Send, reused on retry:
 * a replay returns the first result; the same key with a different `sendAt`
 * is 409 IDEMPOTENCY_KEY_REUSED.
 */
export class SendCampaignDto {
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  @Matches(/^[A-Za-z0-9_-]+$/)
  idempotencyKey: string;

  /** Business-time wall clock `YYYY-MM-DDTHH:mm`, inside the send window. Omit to send now. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  sendAt?: string;
}

export class CampaignSendWindowDto {
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  start: string;

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  end: string;
}

export class CampaignFrequencyCapDto {
  @IsInt()
  @Min(CAMPAIGN_FREQUENCY_CAP_LIMITS.minCount)
  @Max(CAMPAIGN_FREQUENCY_CAP_LIMITS.maxCount)
  count: number;

  @IsInt()
  @Min(CAMPAIGN_FREQUENCY_CAP_LIMITS.minDays)
  @Max(CAMPAIGN_FREQUENCY_CAP_LIMITS.maxDays)
  days: number;
}

/** Settings → Campaigns (D14). Can be tightened, never removed. */
export class UpdateCampaignSettingsDto {
  @ValidateNested()
  @Type(() => CampaignSendWindowDto)
  sendWindow: CampaignSendWindowDto;

  @ValidateNested()
  @Type(() => CampaignFrequencyCapDto)
  frequencyCap: CampaignFrequencyCapDto;

  @IsInt()
  @Min(1)
  @Max(CAMPAIGN_DAILY_CAP_MAX)
  dailyCap: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  fromName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(254)
  replyTo?: string | null;

  /** Required before the first send; defaults to the business address. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  postalAddress?: string | null;
}
