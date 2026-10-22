import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { RESERVATION_STATUSES, TABLE_LIMITS } from '@ocopus/domain';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `POST …/reservations/:id/cancel`. */
export class CancelReservationDto {
  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  reason?: string;
}

/**
 * `POST …/reservations/:id/reject` (CX11): turn down a booking request. The
 * guest hears it (with the reason) unless it is marked `spam`: then nothing
 * is sent and the requesting phone and device are blocked from booking and
 * QR ordering here for 30 days (online requests only).
 */
export class RejectReservationDto {
  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  reason?: string;

  @IsOptional()
  @IsBoolean()
  spam?: boolean;
}

/** `POST …/reservations/:id/seat`. */
export class SeatReservationDto {
  /**
   * Table to seat at; defaults to the booking's assigned table. The table
   * must be `available` or `reserved` (else 409 `TABLE_NOT_AVAILABLE`); it
   * becomes `occupied` with a session linked to the booking.
   */
  @IsString()
  @IsOptional()
  tableId?: string;
}

/**
 * `GET …/reservations`. Filters, sort and paging run on the server
 * (BE-TBL-02), so the web never filters one page on the client. Dates are
 * business-timezone calendar days.
 */
export class ListReservationsQueryDto {
  /** One day (wins over startDate/endDate). */
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  /** Inclusive start day ("Upcoming" = business today). */
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'startDate must be YYYY-MM-DD' })
  startDate?: string;

  /** Inclusive end day ("Past" = business yesterday). */
  @IsOptional()
  @Matches(DATE_ONLY, { message: 'endDate must be YYYY-MM-DD' })
  endDate?: string;

  /**
   * HH:mm on the first day (`date`, else `startDate`): bookings that day
   * before it are left out, later days are kept (BE-DR-13). "Upcoming from
   * now" = `startDate=<today>&fromTime=<now>`.
   */
  @IsOptional()
  @Matches(TIME_HHMM, { message: 'fromTime must be HH:mm' })
  fromTime?: string;

  /** One status, a comma-separated list, or the param repeated. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : value,
  )
  @IsArray()
  @IsIn(RESERVATION_STATUSES, { each: true })
  status?: string[];

  /** Bookings for one table (e.g. today's booking on a reserved table). */
  @IsOptional()
  @IsString()
  tableId?: string;

  /** `online` = the online booking queue (CX11); `manual` | `phone` | `online`. */
  @IsOptional()
  @IsIn(['manual', 'phone', 'online'])
  source?: string;

  /** By date then time. `desc` for past views. Default `asc`. */
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sort?: 'asc' | 'desc';

  /** Page size, 1–100 (default 20). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
