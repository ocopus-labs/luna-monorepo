import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  INCIDENT_CATEGORY_KEYS,
  INCIDENT_DATA_CATEGORY_KEYS,
  INCIDENT_LUNA_ROLES,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
} from '@ocopus/domain';
import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import { AdminOffsetListQueryDto } from 'src/lib/admin-list';

const ID_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const INCIDENT_SORT_KEYS = [
  'createdAt',
  'awareAt',
  'detectedAt',
  'severity',
] as const;

/** Breach register list: newest first; filters server-side, in the URL. */
export class SecurityIncidentListQueryDto extends AdminOffsetListQueryDto {
  @IsOptional()
  @IsIn(INCIDENT_SORT_KEYS)
  sortBy?: (typeof INCIDENT_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(INCIDENT_STATUSES)
  status?: (typeof INCIDENT_STATUSES)[number];

  @IsOptional()
  @IsIn(INCIDENT_SEVERITIES)
  severity?: (typeof INCIDENT_SEVERITIES)[number];

  @IsOptional()
  @IsIn(['true', 'false'])
  drill?: 'true' | 'false';

  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;
}

/**
 * Scope is ids, counts and categories. Free text (title, summary, closure
 * notes) must not name people or carry contact details (runbook §5).
 */
export class CreateSecurityIncidentDto {
  @IsString()
  @MinLength(3)
  @MaxLength(140)
  @Transform(trim)
  title: string;

  @IsIn(INCIDENT_SEVERITIES)
  severity: (typeof INCIDENT_SEVERITIES)[number];

  @IsIn(INCIDENT_CATEGORY_KEYS)
  category: string;

  @IsIn(INCIDENT_LUNA_ROLES)
  lunaRole: (typeof INCIDENT_LUNA_ROLES)[number];

  @IsOptional()
  @IsBoolean()
  personalData?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  @Transform(trim)
  summary?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  occurredAt?: string | null;

  /** First signal; CERT-In's 6 hours run from here. */
  @IsISO8601({ strict: true })
  detectedAt: string;

  /** Confirmed as an incident; the DPDP 72 hours run from here. */
  @IsISO8601({ strict: true })
  awareAt: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @Matches(ID_TOKEN, { each: true })
  affectedBusinessIds?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  affectedUserCount?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  affectedGuestCount?: number | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsIn(INCIDENT_DATA_CATEGORY_KEYS, { each: true })
  dataCategories?: string[];

  /** A tabletop drill: same clocks, never emails anyone. */
  @IsOptional()
  @IsBoolean()
  drill?: boolean;
}

export class UpdateSecurityIncidentDto extends PartialType(
  OmitType(CreateSecurityIncidentDto, ['drill'] as const),
) {
  @IsOptional()
  @IsIn(INCIDENT_STATUSES)
  status?: (typeof INCIDENT_STATUSES)[number];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  containedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  certInReportedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  certInReference?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  boardIntimatedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  boardReportAt?: string | null;

  /** Normally set by the notice tool; settable when owners were told another way. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  tenantsNotifiedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsISO8601({ strict: true })
  usersNotifiedAt?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(4000)
  @Transform(trim)
  closureNotes?: string | null;
}

/** What goes into the owners' email beyond the incident's own fields. */
export class TenantNoticeDto {
  /** What Luna has done and is doing (Rule 7(1)(c)-style). */
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  @Transform(trim)
  measures: string;

  /** Steps the restaurant or its guests can take (Rule 7(1)(d)-style). */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  recommendedSteps?: string;
}

// ── Responses ─────────────────────────────────────────────────────────

export class IncidentClockDto {
  /** certIn | tenants | boardIntimation | boardReport | users */
  key: string;
  label: string;
  basis: string;
  statutory: boolean;
  dueAt: string | null;
  doneAt: string | null;
  /** done | due | overdue | not_applicable */
  state: string;
  note: string | null;
}

export class SecurityIncidentRowDto {
  id: string;
  reference: string;
  title: string;
  severity: string;
  status: string;
  category: string;
  lunaRole: string;
  personalData: boolean;
  drill: boolean;
  detectedAt: Date;
  awareAt: Date;
  affectedBusinessCount: number;
  createdAt: Date;
  /** The soonest clock still running, if any. */
  nextClock: IncidentClockDto | null;
  overdueClocks: number;
}

export class SecurityIncidentListDto {
  data: SecurityIncidentRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  asOf: Date;
  /** Open incidents platform-wide, whatever the filters. */
  openCount: number;
}

export class IncidentBusinessDto {
  id: string;
  name: string | null;
}

export class SecurityIncidentNoticeDto {
  id: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  businessName: string | null;
  /** The owner's user id; the address is never stored. */
  userId: string | null;
  status: string;
  error: string | null;
  createdAt: Date;
}

export class SecurityIncidentDetailDto {
  id: string;
  reference: string;
  title: string;
  severity: string;
  status: string;
  category: string;
  lunaRole: string;
  personalData: boolean;
  drill: boolean;
  summary: string | null;
  occurredAt: Date | null;
  detectedAt: Date;
  awareAt: Date;
  containedAt: Date | null;
  certInReportedAt: Date | null;
  certInReference: string | null;
  boardIntimatedAt: Date | null;
  boardReportAt: Date | null;
  tenantsNotifiedAt: Date | null;
  usersNotifiedAt: Date | null;
  affectedBusinesses: IncidentBusinessDto[];
  affectedUserCount: number | null;
  affectedGuestCount: number | null;
  dataCategories: string[];
  closedAt: Date | null;
  closureNotes: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  clocks: IncidentClockDto[];
  notices: SecurityIncidentNoticeDto[];
}

export class SecurityIncidentResponseDto {
  incident: SecurityIncidentDetailDto;
}

export class TenantNoticePreviewDto {
  subject: string;
  text: string;
  /** Businesses with at least one owner who can be emailed. */
  businesses: number;
  /** Owners the send would email (not yet sent for this incident). */
  recipients: number;
  /** Owners already sent this incident's notice (skipped). */
  alreadySent: number;
}

export class TenantNoticeResultDto {
  sent: number;
  suppressed: number;
  failed: number;
  skipped: number;
  noRecipient: number;
  incident: SecurityIncidentDetailDto;
}
