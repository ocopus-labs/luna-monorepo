import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import {
  DAILY_SUMMARY_DELIVERY_STATUSES,
  DAILY_SUMMARY_SECTIONS,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_RECIPIENT_STATUSES,
  type DailySummaryDeliveryStatus,
  type DailySummarySection,
  type NotificationChannel,
  type NotificationRecipientStatus,
} from '@ocopus/domain';

// ── Settings ──────────────────────────────────────────────────────────────

export class UpdateDailySummarySettingsDto {
  @IsBoolean()
  enabled: boolean;

  /** `HH:mm` on the business clock, in 15-minute steps. */
  @IsString()
  @Matches(/^([01]\d|2[0-3]):(00|15|30|45)$/, {
    message: 'sendAt must be HH:mm in 15-minute steps',
  })
  sendAt: string;

  @IsArray()
  @ArrayMaxSize(DAILY_SUMMARY_SECTIONS.length)
  @IsIn(DAILY_SUMMARY_SECTIONS, { each: true })
  @ApiProperty({ enum: DAILY_SUMMARY_SECTIONS, isArray: true })
  sections: DailySummarySection[];

  /** The section version the form loaded (409 `SETTINGS_CONFLICT` if it moved). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class DailySummaryChannelAccessDto {
  /** The plan includes WhatsApp summaries (`daily-summary`, Starter and up). */
  planIncludes: boolean;
  /** This server can send WhatsApp (WA-01 done, env set). */
  available: boolean;
}

export class DailySummarySettingsResponseDto {
  enabled: boolean;
  sendAt: string;
  @ApiProperty({ enum: DAILY_SUMMARY_SECTIONS, isArray: true })
  sections: DailySummarySection[];
  /** `settings.versions.notifications`. */
  version: number;
  /** The business clock the send time is on (IANA). */
  timeZone: string;
  whatsapp: DailySummaryChannelAccessDto;
  /** Low stock needs Inventory on (Growth). */
  lowStockAvailable: boolean;
  /** Active plus waiting recipients the plan allows. */
  recipientCap: number;
  /** The business's plan tier. */
  tier: string;
  /** MANAGER and above may change it. */
  canEdit: boolean;
}

// ── Recipients ────────────────────────────────────────────────────────────

export class CreateNotificationRecipientDto {
  /** A member of the business (MANAGER and above, or ACCOUNTANT). */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { message: 'userId must be a user id' })
  userId: string;

  @IsIn(NOTIFICATION_CHANNELS)
  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel: NotificationChannel;

  /**
   * WhatsApp: the number, with country code (+91 when left out). Email:
   * ignored; the member's account email is used.
   */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  address?: string;

  /** The notice the adder was shown (`DAILY_SUMMARY_NOTICE_VERSION`). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  noticeVersion?: string;
}

export class VerifyNotificationRecipientDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;
}

export class SummaryDeliveryViewDto {
  @ApiProperty({ enum: DAILY_SUMMARY_DELIVERY_STATUSES })
  status: DailySummaryDeliveryStatus;
  /** `YYYY-MM-DD`. */
  businessDay: string;
  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel: NotificationChannel;
  /** A skip reason or a failure category; never a provider message. */
  reason: string | null;
  at: string;
}

export class NotificationRecipientViewDto {
  id: string;
  userId: string;
  /** The member's name (or their masked email when they have none). */
  name: string;
  /** The member's current role, or null when no longer a member. */
  role: string | null;
  /** The role still allows receiving money figures (checked again at send time). */
  roleAllowed: boolean;
  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel: NotificationChannel;
  /** `+91 98•••• 3210` or `r•••@example.com`. */
  maskedAddress: string;
  @ApiProperty({ enum: NOTIFICATION_RECIPIENT_STATUSES })
  status: NotificationRecipientStatus;
  /** When the current code expires (pending only). */
  codeExpiresAt: string | null;
  verifiedAt: string | null;
  stoppedAt: string | null;
  lastDelivery: SummaryDeliveryViewDto | null;
  /** It's the caller's own. */
  isSelf: boolean;
  /**
   * Who added it when that wasn't the member themselves (`you` for the
   * caller), else null. Shown so a number filed under someone is visible.
   */
  addedBy: string | null;
}

export class NotificationRecipientsResponseDto {
  recipients: NotificationRecipientViewDto[];
  /** Active plus waiting, against `cap`. */
  used: number;
  cap: number;
}

export class EligibleRecipientMemberDto {
  userId: string;
  name: string;
  role: string;
  /** Masked account email (`r•••@example.com`). */
  maskedEmail: string;
  isSelf: boolean;
}

export class EligibleRecipientMembersResponseDto {
  members: EligibleRecipientMemberDto[];
}

export class NotificationRecipientResponseDto {
  recipient: NotificationRecipientViewDto;
}

// ── Preview and test ──────────────────────────────────────────────────────

export class DailySummaryPreviewQueryDto {
  /** `YYYY-MM-DD`, a closed business day within the last 92 days; default yesterday. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  day?: string;
}

export class DailySummaryPreviewLineDto {
  key: string;
  label: string;
  value: string;
}

export class DailySummaryPreviewResponseDto {
  /** `YYYY-MM-DD`. */
  day: string;
  /** `Sat 11 Oct`. */
  dayLabel: string;
  /** summary | quiet | closed (closed: nothing would be sent). */
  @ApiProperty({ enum: ['summary', 'quiet', 'closed'] })
  kind: 'summary' | 'quiet' | 'closed';
  /** The WhatsApp message exactly as it would arrive (empty when closed). */
  whatsappText: string;
  /** The "Open dashboard" button label. */
  buttonLabel: string;
  lines: DailySummaryPreviewLineDto[];
  emailSubject: string;
  /** The email's plain-text body. */
  emailText: string;
  /** The rendered email HTML (shown in a sandboxed frame). */
  emailHtml: string;
}

export class DailySummaryTestResponseDto {
  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel: NotificationChannel;
  maskedAddress: string;
  /** `YYYY-MM-DD` of the summary sent. */
  day: string;
  /** Tests left today (3 a day). */
  remainingToday: number;
}

// ── Account › Notifications ───────────────────────────────────────────────

export class AccountSummarySubscriptionDto {
  recipientId: string;
  businessId: string;
  businessName: string;
  @ApiProperty({ enum: NOTIFICATION_CHANNELS })
  channel: NotificationChannel;
  maskedAddress: string;
  @ApiProperty({ enum: NOTIFICATION_RECIPIENT_STATUSES })
  status: NotificationRecipientStatus;
  /** The business has the summary switched on. */
  summaryEnabled: boolean;
  /** `HH:mm` and zone it arrives at. */
  sendAt: string;
  timeZone: string;
}

/** Account › Notifications: the member's own WhatsApp number. */
export class AddMySummaryNumberDto {
  /** With country code (+91 when left out). */
  @IsString()
  @MaxLength(32)
  address: string;
}

export class AccountSummarySubscriptionsResponseDto {
  subscriptions: AccountSummarySubscriptionDto[];
}
