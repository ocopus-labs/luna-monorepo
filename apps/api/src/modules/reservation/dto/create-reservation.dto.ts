import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  IsEmail,
  Min,
  Max,
  Matches,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { TABLE_LIMITS } from '@ocopus/domain';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateReservationDto {
  @IsString()
  @IsOptional()
  tableId?: string;

  /** Guest name, trimmed (required). */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  customerName: string;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  customerPhone?: string;

  @IsEmail()
  @IsOptional()
  @MaxLength(254)
  customerEmail?: string;

  /** Guests (1–50, Q56). */
  @IsInt()
  @Min(TABLE_LIMITS.partySizeMin)
  @Max(TABLE_LIMITS.partySizeMax)
  partySize: number;

  /** Calendar date in the business timezone. */
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'reservationDate must be in YYYY-MM-DD format',
  })
  reservationDate: string;

  /** Local time in the business timezone. */
  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'reservationTime must be in HH:mm format',
  })
  reservationTime: string;

  @IsInt()
  @Min(15)
  @Max(480)
  @IsOptional()
  duration?: number;

  /** Internal notes (≤ 500 characters, Q56). */
  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  notes?: string;

  /** Guest requests (≤ 500 characters). */
  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  specialRequests?: string;
}
