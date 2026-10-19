import {
  IsBoolean,
  IsIn,
  IsLocale,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  USER_DATE_FORMATS,
  USER_TIME_FORMATS,
  type UserDateFormat,
  type UserTimeFormat,
} from '@ocopus/domain';
import { IsTimeZone } from 'src/lib/common/decorators/is-time-zone.decorator';

/**
 * `PATCH /users/me/preferences`. Every field is optional; only the fields sent
 * change. Notification toggles (AUTH-FR-33) and display preferences (BE-36,
 * AUTH-FR-24) share one document.
 */
export class UpdatePreferencesDto {
  @IsOptional()
  @IsBoolean()
  emailNotifications?: boolean;

  @IsOptional()
  @IsBoolean()
  orderAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  paymentAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  securityAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  weeklyDigest?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingEmails?: boolean;

  @IsOptional()
  @IsBoolean()
  pushNotifications?: boolean;

  /** Owners: email 30 days before a sub-processor change (compliance PR-5). */
  @IsOptional()
  @IsBoolean()
  subprocessorNotices?: boolean;

  /**
   * BCP 47 language tag, e.g. `hi-IN`. `null` clears it: the business
   * default language applies, then English (i18n PR 5).
   */
  @IsOptional()
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsString()
  @MaxLength(35)
  @IsLocale()
  language?: string | null;

  /** IANA timezone, e.g. `Asia/Kolkata`. */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  @IsTimeZone()
  timezone?: string;

  @IsOptional()
  @ApiPropertyOptional({ enum: USER_DATE_FORMATS })
  @IsIn(USER_DATE_FORMATS)
  dateFormat?: UserDateFormat;

  @IsOptional()
  @ApiPropertyOptional({ enum: USER_TIME_FORMATS })
  @IsIn(USER_TIME_FORMATS)
  timeFormat?: UserTimeFormat;

  /**
   * Business to open after sign-in. Must be one the user can open (direct or
   * franchise membership); `null` clears it.
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsUUID()
  defaultBusinessId?: string | null;
}
