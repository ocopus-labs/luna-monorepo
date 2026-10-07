import { PartialType } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  FLOOR_FIXTURE_COLORS,
  FLOOR_FIXTURE_KINDS,
  FLOOR_LIMITS,
  type FloorFixtureColor,
  type FloorFixtureKind,
} from '@ocopus/domain';

/**
 * A non-seatable room object (`FLOOR_FIXTURE_KINDS`). `x, y` is the top-left
 * of the unrotated box; it must lie inside the area's canvas.
 */
export class CreateFloorFixtureDto {
  @IsIn(FLOOR_FIXTURE_KINDS)
  kind: FloorFixtureKind;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasWidthMax)
  x: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasHeightMax)
  y: number;

  /** Default per kind (`DEFAULT_FIXTURE_SIZES`). */
  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.fixtureSizeMin)
  @Max(FLOOR_LIMITS.fixtureSizeMax)
  width?: number;

  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.fixtureSizeMin)
  @Max(FLOOR_LIMITS.fixtureSizeMax)
  height?: number;

  /** Degrees clockwise about the centre, 0–359. */
  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.rotationMin)
  @Max(FLOOR_LIMITS.rotationMax)
  rotation?: number;

  /** Text drawn on it ("Bar", "Kitchen", "Exit"). */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(FLOOR_LIMITS.fixtureLabelMax)
  label?: string | null;

  /** A semantic token key (`FLOOR_FIXTURE_COLORS`), never a hex; null = the kind's default. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(FLOOR_FIXTURE_COLORS)
  color?: FloorFixtureColor | null;
}

export class UpdateFloorFixtureDto extends PartialType(CreateFloorFixtureDto) {}
