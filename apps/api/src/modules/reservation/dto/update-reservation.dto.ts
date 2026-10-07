import {
  IsString,
  IsOptional,
  IsInt,
  IsEmail,
  IsIn,
  IsNotEmpty,
  Min,
  Max,
  Matches,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { RESERVATION_STATUSES, TABLE_LIMITS } from '@ocopus/domain';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateReservationDto {
  /** Table to assign; also the table a `status: 'seated'` change seats at. */
  @IsString()
  @IsOptional()
  tableId?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @IsOptional()
  customerName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  customerPhone?: string;

  @IsEmail()
  @IsOptional()
  @MaxLength(254)
  customerEmail?: string;

  @IsInt()
  @Min(TABLE_LIMITS.partySizeMin)
  @Max(TABLE_LIMITS.partySizeMax)
  @IsOptional()
  partySize?: number;

  @IsString()
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'reservationDate must be in YYYY-MM-DD format',
  })
  reservationDate?: string;

  @IsString()
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'reservationTime must be in HH:mm format',
  })
  reservationTime?: string;

  @IsInt()
  @Min(15)
  @Max(480)
  @IsOptional()
  duration?: number;

  /**
   * Move the booking. Only the moves in `RESERVATION_TRANSITIONS`
   * (`@ocopus/domain`) are accepted: anything else is 400
   * `RESERVATION_INVALID_TRANSITION`. `seated` seats at `tableId` (or the
   * assigned table) and starts its session, like `POST …/:id/seat`.
   */
  @IsIn(RESERVATION_STATUSES)
  @IsOptional()
  status?: string;

  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  notes?: string;

  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  specialRequests?: string;
}
