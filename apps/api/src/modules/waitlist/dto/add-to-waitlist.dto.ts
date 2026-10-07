import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { TABLE_LIMITS } from '@ocopus/domain';

export class AddToWaitlistDto {
  /** Guest name, trimmed (required). */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  customerName: string;

  @IsString()
  @IsOptional()
  @MaxLength(32)
  customerPhone?: string;

  /** Guests (1–50, Q56). */
  @IsInt()
  @Min(TABLE_LIMITS.partySizeMin)
  @Max(TABLE_LIMITS.partySizeMax)
  partySize: number;

  /** ≤ 500 characters (Q56). */
  @IsString()
  @IsOptional()
  @MaxLength(TABLE_LIMITS.notesMax)
  notes?: string;
}

/** `PATCH …/waitlist/:id/seat`. */
export class SeatWaitlistEntryDto {
  /**
   * Seat at this `available` table (needs the `tables` feature). The table
   * becomes `occupied` with a session and no order; the first dine-in order
   * for it attaches to that session (BE-TBL-06). Omit to only mark the entry
   * seated.
   */
  @IsString()
  @IsOptional()
  tableId?: string;
}
