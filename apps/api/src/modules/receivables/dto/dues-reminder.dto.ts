import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  DUES_REMINDER_BULK_MAX,
  DUES_REMINDER_CHANNELS,
  DUES_REMINDER_LIMITS,
  type DuesReminderChannel,
  type DuesReminderStatus,
  type DuesReminderTrigger,
} from '@ocopus/domain';

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class DuesReminderSettingsDto {
  enabled: boolean;
  overdueDays: number;
  quietStart: string;
  quietEnd: string;
  channels: DuesReminderChannel[];
  linkDays: number;
}

/** A channel and whether this deployment can send on it. */
export class DuesReminderChannelStateDto {
  channel: DuesReminderChannel;
  /** The DLT / Meta template is registered and switched on here. */
  available: boolean;
}

export class DuesReminderSettingsResponseDto {
  settings: DuesReminderSettingsDto;
  /** 0 until first saved. */
  version: number;
  channels: DuesReminderChannelStateDto[];
}

export class UpdateDuesReminderSettingsDto {
  @IsBoolean()
  enabled: boolean;

  @IsInt()
  @Min(DUES_REMINDER_LIMITS.overdueDays.min)
  @Max(DUES_REMINDER_LIMITS.overdueDays.max)
  overdueDays: number;

  @Matches(HH_MM)
  quietStart: string;

  @Matches(HH_MM)
  quietEnd: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(DUES_REMINDER_CHANNELS, { each: true })
  channels: DuesReminderChannel[];

  @IsInt()
  @Min(DUES_REMINDER_LIMITS.linkDays.min)
  @Max(DUES_REMINDER_LIMITS.linkDays.max)
  linkDays: number;

  /** The version the form was read at (409 SETTINGS_CONFLICT when stale). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class DuesReminderSelectionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DUES_REMINDER_BULK_MAX)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  customerIds: string[];
}

/** Where a reminder would go: the channel and a masked hint (last 4 / `p•••@gmail.com`). */
export class DuesReminderRouteDto {
  channel: DuesReminderChannel;
  to: string;
}

export class DuesReminderRecipientDto {
  customerId: string;
  name: string;
  currency: string;
  balance: string;
  overdue: string;
  lastRemindedAt: string | null;
  routes: DuesReminderRouteDto[];
  /**
   * Why nothing would go: `nothing_owed`, `no_contact`, `opted_out`,
   * `recent` (reminded in the last hour), `not_found`; null when it goes.
   */
  skip: string | null;
}

/** The message as the customer will read it (the link is a placeholder). */
export class DuesReminderMessageDto {
  locale: string;
  subject: string;
  heading: string;
  paragraphs: string[];
  actionLabel: string;
  footer: string;
  /** The SMS / WhatsApp text, when either channel is on. */
  sms: string | null;
}

export class DuesReminderPreviewDto {
  message: DuesReminderMessageDto;
  recipients: DuesReminderRecipientDto[];
  /** How many would get one. */
  sendable: number;
}

export class DuesReminderResultDto {
  customerId: string;
  /** A DUES_REMINDER_STATUSES value, or `skipped`. */
  status: string;
  channels: DuesReminderChannel[];
  skip: string | null;
}

export class DuesReminderSendResponseDto {
  sent: number;
  skipped: number;
  failed: number;
  results: DuesReminderResultDto[];
}

export class DuesReminderLogEntryDto {
  id: string;
  createdAt: string;
  trigger: DuesReminderTrigger;
  /** The member who sent it (display name), null for the schedule. */
  sentByName: string | null;
  status: DuesReminderStatus;
  channels: DuesReminderChannel[];
  currency: string;
  balance: string;
  overdue: string;
  /** When the customer last opened that reminder's statement link. */
  openedAt: string | null;
}

export class DuesReminderLogDto {
  reminders: DuesReminderLogEntryDto[];
}

// ── Public statement page (`/s/<token>`) ─────────────────────────────────

export class PublicStatementBusinessDto {
  name: string;
  logo: string | null;
}

export class PublicStatementCustomerDto {
  name: string;
}

export class PublicStatementBillDto {
  /** Invoice number, else the order number; `Opening balance`. */
  label: string;
  kind: 'invoice' | 'opening';
  docDate: string;
  dueDate: string;
  outstanding: string;
  daysPastDue: number;
}

export class PublicStatementDto {
  business: PublicStatementBusinessDto;
  customer: PublicStatementCustomerDto;
  currency: string;
  /** Business date the figures are for. */
  asOf: string;
  /** The account balance (charged − refunded − received), the Receivables figure. */
  balance: string;
  /** Past due, never more than the balance (an advance lowers both). */
  overdue: string;
  /** Advances and credit notes not yet set against a bill (the open bills less this = the balance). */
  credit: string;
  openBills: PublicStatementBillDto[];
  expiresAt: string;
  /** `upi://pay?…` for the balance when the business takes UPI; else null. */
  upiPayUrl: string | null;
}
