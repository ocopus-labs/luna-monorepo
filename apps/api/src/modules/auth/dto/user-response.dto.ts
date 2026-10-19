/**
 * Response shapes for the `/users/*` account endpoints, for the OpenAPI
 * document. The services build these objects; nothing here transforms them.
 */
import { ApiProperty } from '@nestjs/swagger';
import {
  USER_DATE_FORMATS,
  USER_TIME_FORMATS,
  type UserDateFormat,
  type UserTimeFormat,
} from '@ocopus/domain';

export class UserProfileDto {
  id: string;
  email: string;
  name?: string;
  /** Avatar URL (`POST /uploads/images` then Better Auth `update-user`). */
  image?: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  /**
   * Role in the user's most recently joined business, `staff` when none.
   * Kept for older clients; use `GET /business` for per-business roles.
   */
  role: string;
  createdAt: Date;
  /** Set while an account deletion is pending (BE-12); null otherwise. */
  deletionRequestedAt: Date | null;
  /** `deletionRequestedAt` + 30 days: when the account is anonymised. */
  deletionScheduledFor: Date | null;
  /**
   * Saved UI language (BCP 47, e.g. `hi-IN`); null until the user picks one
   * (then the business default applies, then English).
   */
  @ApiProperty({ type: String, nullable: true })
  language: string | null;
}

/** `GET /users/me` and `GET /users/profile`. */
export class UserProfileResponseDto {
  user: UserProfileDto;
}

/** `DELETE /users/me` (202) and `POST /users/me/cancel-deletion` (200). */
export class DeletionStatusResponseDto {
  message: string;
  /** Null after a cancel. */
  deletionRequestedAt: Date | null;
  /** When the account is anonymised; null after a cancel. */
  deletionScheduledFor: Date | null;
}

/** One business or franchise listed in an `ACCOUNT_OWNS_BUSINESSES` error. */
export class DeletionBlockerDto {
  id: string;
  name: string;
  slug: string;
}

/** `details` of the 409 `ACCOUNT_OWNS_BUSINESSES` from `DELETE /users/me`. */
export class DeletionBlockersDto {
  businesses: DeletionBlockerDto[];
  franchises: DeletionBlockerDto[];
}

export class AccountOwnsBusinessesErrorDto {
  statusCode: number;
  @ApiProperty({ enum: ['ACCOUNT_OWNS_BUSINESSES'] })
  code: 'ACCOUNT_OWNS_BUSINESSES';
  message: string[];
  details: DeletionBlockersDto;
}

/** Every stored preference, with defaults filled in. */
export class UserPreferencesDto {
  /** Master switch: off disables every email below. */
  emailNotifications: boolean;
  orderAlerts: boolean;
  paymentAlerts: boolean;
  securityAlerts: boolean;
  weeklyDigest: boolean;
  /** Mirror of the `marketing` consent; the consent record is authoritative. */
  marketingEmails: boolean;
  /** Not used at launch (push is out of scope). */
  pushNotifications: boolean;
  /** Owners: email 30 days before a sub-processor change (default on). */
  subprocessorNotices: boolean;
  /** BCP 47 tag; null = not chosen (business default, then English). */
  @ApiProperty({ type: String, nullable: true })
  language: string | null;
  /** IANA zone; default `Asia/Kolkata`. */
  timezone: string;
  @ApiProperty({ enum: USER_DATE_FORMATS })
  dateFormat: UserDateFormat;
  @ApiProperty({ enum: USER_TIME_FORMATS })
  timeFormat: UserTimeFormat;
  /** Business to open after sign-in; null = the business list. */
  defaultBusinessId: string | null;
}

/** `GET` and `PATCH /users/me/preferences`. */
export class UserPreferencesResponseDto {
  preferences: UserPreferencesDto;
}

/** A staff data export job (compliance PR-4, export v2). */
export class DataExportJobDto {
  id: string;
  /** queued | running | ready | failed | expired */
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  /** When the emailed link stops working and the file is deleted. */
  expiresAt: Date | null;
  downloadedAt: Date | null;
  sizeBytes: number | null;
  /** An error code when `failed`. */
  error: string | null;
}

/** `POST /users/me/export`. */
export class DataExportResponseDto {
  message: string;
  /** The export being prepared; the link to the ZIP is emailed when it is ready. */
  job: DataExportJobDto;
  /** True when an export already being prepared was returned instead of a new one. */
  reused: boolean;
}

export class DataExportStatusResponseDto {
  /** The newest export, or null when none was asked for. */
  job: DataExportJobDto | null;
}

/** Effective optional consents in `NoticeStatusResponseDto`. */
export class OptionalConsentsDto {
  marketing: boolean;
  analytics: boolean;
}

/** `GET /users/me/consents/notice` (compliance PR-5). */
export class NoticeStatusResponseDto {
  /** The privacy-notice version in force (`CONSENT_POLICY_VERSION`). */
  currentVersion: string;
  /** The latest version this user acknowledged; null when never. */
  acknowledgedVersion: string | null;
  acknowledgedAt: string | null;
  /** True until the current version is acknowledged. */
  required: boolean;
  optional: OptionalConsentsDto;
}

/** One business where the assistant disclosure was acknowledged. */
export class AssistantConsentEntryDto {
  businessId: string;
  businessName: string;
  version: string;
  acknowledgedAt: string;
}

/** `GET /users/me/consents/assistant`. */
export class AssistantConsentListResponseDto {
  consents: AssistantConsentEntryDto[];
}

/** `DELETE /users/me/consents/assistant/:businessId`. */
export class AssistantConsentWithdrawResponseDto {
  withdrawn: number;
}
