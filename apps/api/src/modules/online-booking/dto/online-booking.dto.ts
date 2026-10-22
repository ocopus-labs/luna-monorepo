import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  GUEST_LANGUAGES,
  ONLINE_BOOKING_LIMITS,
  ONLINE_BOOKING_MODES,
  ONLINE_BOOKING_SLOT_STEPS,
  RESERVATION_STATUSES,
  type GuestLanguage,
  type OnlineBookingMode,
  type OnlineBookingSlotStep,
  type ReservationStatus,
} from '@ocopus/domain';

/*
 * Online table bookings (CX11, consumer-pages-plan v2 §8). The DTOs check
 * shape and bounds; the service then reads every stored value back through
 * `resolveOnlineBookingSettings` and re-checks a booking against the slot
 * grid, the caps and the blocklist on the server. Nothing the guest sends
 * decides availability.
 */

const L = ONLINE_BOOKING_LIMITS;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Optional and nullable: skip the checks for null or a missing key. */
const nullable = (_: object, v: unknown) => v !== null && v !== undefined;

// ── Settings › Online bookings (staff, MANAGER+) ─────────────────────────

export class OnlineBookingNoteTranslationsDto {
  @IsOptional()
  @IsString()
  @MaxLength(L.noteMax)
  hi?: string;

  @IsOptional()
  @IsString()
  @MaxLength(L.noteMax)
  mr?: string;
}

export class UpdateOnlineBookingSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ enum: ONLINE_BOOKING_MODES, required: false })
  @IsOptional()
  @IsIn(ONLINE_BOOKING_MODES)
  mode?: OnlineBookingMode;

  @ApiProperty({ enum: ONLINE_BOOKING_SLOT_STEPS, required: false })
  @IsOptional()
  @IsIn(ONLINE_BOOKING_SLOT_STEPS)
  slotMinutes?: OnlineBookingSlotStep;

  @IsOptional()
  @IsInt()
  @Min(L.durationMin)
  @Max(L.durationMax)
  durationMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.partySizeMax)
  minPartySize?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.partySizeMax)
  maxPartySize?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(L.leadMax)
  leadMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(L.daysAheadMin)
  @Max(L.daysAheadMax)
  maxDaysAhead?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.perSlotMax)
  maxBookingsPerSlot?: number;

  /** null = no cover cap. */
  @ApiProperty({ required: false, nullable: true, type: Number })
  @ValidateIf(nullable)
  @IsInt()
  @Min(1)
  @Max(L.coversPerSlotMax)
  maxCoversPerSlot?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(L.perPhonePerDayMax)
  maxPerPhonePerDay?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(L.cancelCutoffMax)
  cancelCutoffMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(L.lastSeatingMax)
  lastSeatingMinutes?: number;

  @ApiProperty({ required: false, nullable: true, type: String })
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(L.noteMax)
  note?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    type: OnlineBookingNoteTranslationsDto,
  })
  @ValidateIf(nullable)
  @ValidateNested()
  @Type(() => OnlineBookingNoteTranslationsDto)
  noteTranslations?: OnlineBookingNoteTranslationsDto | null;

  /** The section version the form loaded (409 `SETTINGS_CONFLICT` when stale). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class OnlineBookingSettingsDto {
  enabled: boolean;
  @ApiProperty({ enum: ONLINE_BOOKING_MODES })
  mode: OnlineBookingMode;
  @ApiProperty({ enum: ONLINE_BOOKING_SLOT_STEPS })
  slotMinutes: OnlineBookingSlotStep;
  durationMinutes: number;
  minPartySize: number;
  maxPartySize: number;
  leadMinutes: number;
  maxDaysAhead: number;
  maxBookingsPerSlot: number;
  @ApiProperty({ nullable: true, type: Number })
  maxCoversPerSlot: number | null;
  maxPerPhonePerDay: number;
  cancelCutoffMinutes: number;
  lastSeatingMinutes: number;
  @ApiProperty({ nullable: true, type: String })
  note: string | null;
  noteTranslations?: OnlineBookingNoteTranslationsDto;
}

export class OnlineBookingSettingsResponseDto {
  settings: OnlineBookingSettingsDto;
  /** `settings.versions.onlineBooking` (send back as `expectedVersion`). */
  version: number;
  /** The guest booking page (share it, print its QR). */
  bookingUrl: string;
  /** False when the business has no opening hours set: no slot can be offered. */
  hoursConfigured: boolean;
}

// ── Guest: booking page ──────────────────────────────────────────────────

export class PublicBookingBusinessDto {
  name: string;
  slug: string;
  @ApiProperty({ nullable: true, type: String })
  logo: string | null;
}

export class PublicBookingDateDto {
  /** `YYYY-MM-DD` in the outlet's zone. */
  date: string;
  /** The business has opening hours that day (it may still be full). */
  open: boolean;
}

export class PublicBookingPartyDto {
  min: number;
  max: number;
}

export class PublicBookingNoteTranslationsDto {
  hi?: string;
  mr?: string;
}

export class PublicBookingConfigDto {
  business: PublicBookingBusinessDto;
  @ApiProperty({ enum: ONLINE_BOOKING_MODES })
  mode: OnlineBookingMode;
  party: PublicBookingPartyDto;
  durationMinutes: number;
  /** The IANA zone every date and time here is in. */
  timezone: string;
  /** Today in that zone. */
  today: string;
  dates: PublicBookingDateDto[];
  cancelCutoffMinutes: number;
  @ApiProperty({ nullable: true, type: String })
  note: string | null;
  noteTranslations?: PublicBookingNoteTranslationsDto;
}

export class BookingSlotsQueryDto {
  @Matches(DAY)
  date: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(L.partySizeMax)
  party: number;
}

export class BookingSlotDto {
  /** `HH:mm` on the date, outlet time. */
  time: string;
  available: boolean;
  @ApiProperty({ enum: ['full', 'too_soon'], required: false })
  reason?: 'full' | 'too_soon';
}

export class BookingSlotsResponseDto {
  date: string;
  timezone: string;
  partySize: number;
  slots: BookingSlotDto[];
}

export class CreateBookingDto {
  @Matches(DAY)
  date: string;

  @Matches(HHMM)
  time: string;

  @IsInt()
  @Min(1)
  @Max(L.partySizeMax)
  partySize: number;

  /** The name the table is under; defaults to the account's name. */
  @IsOptional()
  @IsString()
  @MaxLength(L.guestNameMax)
  name?: string;

  /** A note to the restaurant ("a high chair, please"). */
  @IsOptional()
  @IsString()
  @MaxLength(L.guestNoteMax)
  note?: string;

  /** The guest's page language, for their messages. */
  @ApiProperty({ enum: GUEST_LANGUAGES, required: false })
  @IsOptional()
  @IsIn(GUEST_LANGUAGES)
  locale?: GuestLanguage;
}

// ── Guest: tracker (`/b/<token>`) ────────────────────────────────────────

export class BookingLocationDto {
  lat: number;
  lng: number;
}

export class BookingTrackerBusinessDto {
  name: string;
  slug: string;
  @ApiProperty({ nullable: true, type: String })
  logo: string | null;
  /** The outlet's pin for directions, only when the owner shows the map. */
  @ApiProperty({ nullable: true, type: BookingLocationDto })
  location: BookingLocationDto | null;
}

export class BookingCancelStateDto {
  /** The guest can cancel on the tracker now. */
  allowed: boolean;
  /** Until when (ISO); null once seated, finished or cancelled. */
  @ApiProperty({ nullable: true, type: String })
  until: string | null;
}

export class BookingTrackerReviewDto {
  canReview: boolean;
  @ApiProperty({ enum: ['ok', 'not_yet', 'window_closed'] })
  eligibility: 'ok' | 'not_yet' | 'window_closed';
  reviewed: boolean;
}

export class BookingTrackerDto {
  @ApiProperty({ enum: RESERVATION_STATUSES })
  status: ReservationStatus;
  /** `YYYY-MM-DD` and `HH:mm` in `timezone`. */
  date: string;
  time: string;
  /** The slot as an instant (ISO). */
  startsAt: string;
  timezone: string;
  partySize: number;
  durationMinutes: number;
  /** The guest's own note, as they sent it. */
  @ApiProperty({ nullable: true, type: String })
  note: string | null;
  /** `guest` | `staff` once cancelled. */
  @ApiProperty({ nullable: true, enum: ['guest', 'staff'] })
  cancelledBy: 'guest' | 'staff' | null;
  /** The business's reason, when they cancelled it with one. */
  @ApiProperty({ nullable: true, type: String })
  cancellationReason: string | null;
  cancel: BookingCancelStateDto;
  /** `GET public/booking/:token/ics` answers (pending or confirmed). */
  calendar: boolean;
  review: BookingTrackerReviewDto;
  business: BookingTrackerBusinessDto;
}

export class CreateBookingResponseDto extends BookingTrackerDto {
  /** The tracker token (`/b/<token>`); keep it, it is the guest's link. */
  token: string;
}

// ── Guest account: `GET customer-auth/me/bookings` ───────────────────────

export class MyBookingBusinessDto {
  id: string;
  name: string;
  slug: string;
  @ApiProperty({ nullable: true, type: String })
  logo: string | null;
}

export class MyBookingRowDto {
  id: string;
  @ApiProperty({ enum: RESERVATION_STATUSES })
  status: ReservationStatus;
  date: string;
  time: string;
  @ApiProperty({ nullable: true, type: String })
  startsAt: string | null;
  partySize: number;
  /** Not yet past and still live. */
  upcoming: boolean;
  /** The tracker token; null once the link was cleared (retention). */
  @ApiProperty({ nullable: true, type: String })
  token: string | null;
  business: MyBookingBusinessDto;
}

export class MyBookingsResponseDto {
  /** Upcoming soonest first, then past newest first. */
  bookings: MyBookingRowDto[];
}
