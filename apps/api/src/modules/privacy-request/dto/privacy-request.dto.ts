import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  DSR_CHANNELS,
  DSR_KINDS,
  DSR_PUBLIC_KINDS,
  DSR_REGIMES,
  DSR_RESOLUTIONS,
  DSR_STATUSES,
  DSR_SUBJECT_KINDS,
} from '@ocopus/domain';
import { AdminOffsetListQueryDto } from 'src/lib/admin-list';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const ID_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const SUBJECT_ID = /^(?=.*[A-Za-z])[A-Za-z0-9_-]{8,64}$/;

export const PRIVACY_REQUEST_SORT_KEYS = [
  'createdAt',
  'receivedAt',
  'dueAt',
] as const;
export const DSR_CLOCK_FILTERS = ['on_track', 'alert', 'overdue'] as const;
/** Why a business is on legal hold: codes only (the audit row keeps them). */
export const LEGAL_HOLD_REASONS = [
  'litigation',
  'regulator',
  'tax_audit',
  'law_enforcement',
  'other',
] as const;

// ── Public intake ─────────────────────────────────────────────────────

/** `POST /privacy/requests`: anyone, no account. Starts once the email is verified. */
export class CreatePrivacyRequestDto {
  @IsEmail()
  @MaxLength(254)
  @Transform(trim)
  email: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  name?: string;

  @IsIn(DSR_PUBLIC_KINDS)
  kind: (typeof DSR_KINDS)[number];

  /** What they want; sealed at rest, shown only to whoever handles it. */
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  @Transform(trim)
  message: string;

  /** The restaurant they mean, as they know it (name or the link's slug). Empty: Luna. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  restaurant?: string;

  /** They are in the EU or UK: GDPR's one month applies instead of DPDP's 90 days. */
  @IsOptional()
  @IsBoolean()
  inEuOrUk?: boolean;

  /** Left empty by people; bots fill it (the request is dropped silently). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

export class VerifyPrivacyRequestDto {
  @Matches(/^\d{6}$/, { message: 'code must be the 6 digits from the email' })
  code: string;
}

export class PrivacyRequestSubmittedDto {
  /** Pass to the verify call with the emailed code. */
  requestId: string;
  /** When the code stops working. */
  codeExpiresAt: Date;
}

export class PrivacyRequestVerifiedDto {
  /** `DSR-YYYYMMDD-XXXX`: quote it when writing to us. */
  reference: string;
  /** The date we will answer by. */
  dueAt: Date;
  /** restaurant: passed to the restaurant that holds the data; luna: our grievance officer. */
  routedTo: string;
  /** The restaurant's name when it was routed there. */
  restaurantName: string | null;
}

// ── Staff views (admin and owners) ────────────────────────────────────

/** A business's queue (its own guests' requests; the scope comes from the route). */
export class BusinessPrivacyRequestListQueryDto extends AdminOffsetListQueryDto {
  @IsOptional()
  @IsIn(PRIVACY_REQUEST_SORT_KEYS)
  sortBy?: (typeof PRIVACY_REQUEST_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(DSR_STATUSES)
  status?: (typeof DSR_STATUSES)[number];

  /** `active`: open or in progress (the default view of a queue). */
  @IsOptional()
  @IsIn(['active', 'closed'])
  state?: 'active' | 'closed';

  @IsOptional()
  @IsIn(DSR_KINDS)
  kind?: (typeof DSR_KINDS)[number];

  @IsOptional()
  @IsIn(DSR_SUBJECT_KINDS)
  subjectKind?: (typeof DSR_SUBJECT_KINDS)[number];

  @IsOptional()
  @IsIn(DSR_CHANNELS)
  channel?: (typeof DSR_CHANNELS)[number];

  @IsOptional()
  @IsIn(DSR_REGIMES)
  regime?: (typeof DSR_REGIMES)[number];

  /** Only requests whose clock is in this state. */
  @IsOptional()
  @IsIn(DSR_CLOCK_FILTERS)
  clock?: (typeof DSR_CLOCK_FILTERS)[number];
}

/** Luna's admin queue: every request, optionally one business's. */
export class PrivacyRequestListQueryDto extends BusinessPrivacyRequestListQueryDto {
  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;
}

/** An admin logs a request that arrived by email, phone or in person. */
export class CreateLoggedPrivacyRequestDto {
  @IsIn(DSR_SUBJECT_KINDS)
  subjectKind: (typeof DSR_SUBJECT_KINDS)[number];

  /**
   * users.id, end_customers.id or customers.id when known. Must contain a
   * letter, so a phone number can't be typed in: the ledger holds ids only.
   */
  @IsOptional()
  @Matches(SUBJECT_ID, {
    message: 'subjectId must be an id, not a phone or email',
  })
  subjectId?: string;

  /** The restaurant answering as fiduciary (a guest's request). */
  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;

  @IsIn(DSR_KINDS)
  kind: (typeof DSR_KINDS)[number];

  @IsIn(DSR_CHANNELS.filter((c) => c !== 'self_service' && c !== 'web_form'))
  channel: (typeof DSR_CHANNELS)[number];

  @IsOptional()
  @IsIn(DSR_REGIMES)
  regime?: (typeof DSR_REGIMES)[number];

  /** When it arrived; default now. The deadline runs from here. */
  @IsOptional()
  @IsISO8601({ strict: true })
  receivedAt?: string;
}

export class UpdatePrivacyRequestDto {
  @IsOptional()
  @IsIn(['in_progress', 'completed', 'rejected', 'withdrawn'])
  status?: 'in_progress' | 'completed' | 'rejected' | 'withdrawn';

  /** Required when closing. */
  @IsOptional()
  @IsIn(DSR_RESOLUTIONS)
  resolution?: (typeof DSR_RESOLUTIONS)[number];

  /** Make the caller the handler. */
  @IsOptional()
  @IsBoolean()
  assignToMe?: boolean;

  /** Switch DPDP/GDPR while open; the deadline is recomputed from receipt. */
  @IsOptional()
  @IsIn(DSR_REGIMES)
  regime?: (typeof DSR_REGIMES)[number];
}

export class PrivacyRequestClockDto {
  /** not_started | on_track | alert | overdue | closed */
  state: string;
  dueAt: string | null;
  alertAt: string | null;
  daysRemaining: number | null;
}

export class PrivacyRequestRowDto {
  id: string;
  reference: string;
  subjectKind: string;
  subjectId: string | null;
  businessId: string | null;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  restaurantId: string | null;
  businessName: string | null;
  kind: string;
  channel: string;
  regime: string;
  status: string;
  receivedAt: Date | null;
  dueAt: Date | null;
  closedAt: Date | null;
  resolution: string | null;
  handledBy: string | null;
  alertSentAt: Date | null;
  createdAt: Date;
  clock: PrivacyRequestClockDto;
}

export class PrivacyRequestListDto {
  data: PrivacyRequestRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  asOf: Date;
  /** Open or in progress, whatever the filters. */
  openCount: number;
  /** Past their deadline and still open, whatever the filters. */
  overdueCount: number;
}

/** What the requester typed (public form only), opened for the handler. */
export class PrivacyRequestContactDto {
  email: string | null;
  name: string | null;
  message: string | null;
  /** The restaurant they named, as typed. */
  restaurantHint: string | null;
  verifiedAt: Date | null;
}

export class PrivacyRequestDetailDto extends PrivacyRequestRowDto {
  auditRef: string | null;
  contact: PrivacyRequestContactDto | null;
}

export class PrivacyRequestResponseDto {
  request: PrivacyRequestDetailDto;
}

// ── Legal hold ────────────────────────────────────────────────────────

export class SetLegalHoldDto {
  /** ISO instant in the future (≤ 10 years); null clears the hold. */
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  until: string | null;

  @IsIn(LEGAL_HOLD_REASONS)
  reason: (typeof LEGAL_HOLD_REASONS)[number];
}

export class LegalHoldResponseDto {
  businessId: string;
  legalHoldUntil: Date | null;
}
