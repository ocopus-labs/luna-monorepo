import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { FLOOR_LIMITS, TABLE_SIDES, type TableSide } from '@ocopus/domain';

/**
 * Chairs per side in the table's unrotated frame (`TableSeatLayout` in
 * `@ocopus/domain`). The sides must add up to the table's capacity; round,
 * oval and high-top tables take none (send null). `benchSides` is for booths:
 * one side, or two opposite sides.
 */
export class TableSeatLayoutDto {
  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.seatsPerSideMax)
  top: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.seatsPerSideMax)
  right: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.seatsPerSideMax)
  bottom: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.seatsPerSideMax)
  left: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @IsIn(TABLE_SIDES, { each: true })
  benchSides?: TableSide[];
}
