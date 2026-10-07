import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  IsObject,
  IsEnum,
  IsBoolean,
  Min,
  Max,
  MaxLength,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FLOOR_LIMITS } from '@ocopus/domain';
import { TABLE_SHAPES, TableShape } from '../interfaces';
import { TableSeatLayoutDto } from './table-geometry.dto';

export class TablePositionDto {
  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasWidthMax)
  x: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasWidthMax)
  y: number;

  /**
   * Deprecated: send `areaId` on the table instead. A name here files the
   * table under the area with that name (created if missing).
   */
  @IsString()
  @IsOptional()
  @MaxLength(FLOOR_LIMITS.areaNameMax)
  floor?: string;

  /** A grouping within the area ("Window", "Patio"). */
  @IsString()
  @IsOptional()
  @MaxLength(FLOOR_LIMITS.sectionMax)
  section?: string;
}

export class TableDimensionsDto {
  @IsInt()
  @Min(FLOOR_LIMITS.tableSizeMin)
  @Max(FLOOR_LIMITS.tableSizeMax)
  width: number;

  @IsInt()
  @Min(FLOOR_LIMITS.tableSizeMin)
  @Max(FLOOR_LIMITS.tableSizeMax)
  height: number;
}

export class TableSettingsDto {
  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(50)
  minPartySize?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(50)
  maxPartySize?: number;

  @IsBoolean()
  @IsOptional()
  isReservable?: boolean;

  @IsInt()
  @IsOptional()
  @Min(15)
  defaultTurnoverTime?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

export class CreateTableDto {
  @IsString()
  @IsNotEmpty()
  tableNumber: string;

  @IsString()
  @IsNotEmpty()
  displayName: string;

  /** Seats (1–50, Q56). */
  @IsInt()
  @Min(1)
  @Max(50)
  capacity: number;

  @IsObject()
  @ValidateNested()
  @Type(() => TablePositionDto)
  position: TablePositionDto;

  @IsEnum(TABLE_SHAPES)
  @IsOptional()
  shape?: TableShape;

  @IsObject()
  @ValidateNested()
  @Type(() => TableDimensionsDto)
  @IsOptional()
  dimensions?: TableDimensionsDto;

  /**
   * The floor area (room) the table stands in. Omitted on create: the
   * business's first area ("Main floor" is created when there is none).
   */
  @IsString()
  @IsOptional()
  areaId?: string;

  /** Degrees clockwise about the centre, 0–359. */
  @IsInt()
  @Min(FLOOR_LIMITS.rotationMin)
  @Max(FLOOR_LIMITS.rotationMax)
  @IsOptional()
  rotation?: number;

  /**
   * Chairs per side; null = the default for the shape and capacity
   * (`defaultSeatLayout`). Must add up to the capacity.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => TableSeatLayoutDto)
  seatLayout?: TableSeatLayoutDto | null;

  @IsObject()
  @ValidateNested()
  @Type(() => TableSettingsDto)
  @IsOptional()
  settings?: TableSettingsDto;
}
