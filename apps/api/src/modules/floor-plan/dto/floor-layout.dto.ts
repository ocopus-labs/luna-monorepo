import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  FLOOR_FIXTURE_COLORS,
  FLOOR_FIXTURE_KINDS,
  FLOOR_LIMITS,
  TABLE_SHAPES,
  type FloorFixtureColor,
  type FloorFixtureKind,
  type TableShape,
} from '@ocopus/domain';
import { TableSeatLayoutDto } from 'src/modules/table';

/** One table's placement in `PUT …/layout`. */
export class FloorLayoutTableDto {
  /** An existing table of this business; it moves into this area if elsewhere. */
  @IsString()
  @IsNotEmpty()
  id: string;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasWidthMax)
  x: number;

  @IsInt()
  @Min(0)
  @Max(FLOOR_LIMITS.canvasHeightMax)
  y: number;

  @IsInt()
  @Min(FLOOR_LIMITS.tableSizeMin)
  @Max(FLOOR_LIMITS.tableSizeMax)
  width: number;

  @IsInt()
  @Min(FLOOR_LIMITS.tableSizeMin)
  @Max(FLOOR_LIMITS.tableSizeMax)
  height: number;

  @IsInt()
  @Min(FLOOR_LIMITS.rotationMin)
  @Max(FLOOR_LIMITS.rotationMax)
  rotation: number;

  @IsIn(TABLE_SHAPES)
  shape: TableShape;

  /**
   * Omitted: keep the stored layout (dropped if it no longer fits the shape).
   * Null: use the default. Otherwise it must add up to the table's capacity.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => TableSeatLayoutDto)
  seatLayout?: TableSeatLayoutDto | null;

  /** Grouping within the area; omitted keeps the stored one, null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(FLOOR_LIMITS.sectionMax)
  section?: string | null;
}

/** One fixture in `PUT …/layout`. No `id` creates it; a known id updates it. */
export class FloorLayoutFixtureDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  id?: string;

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

  @IsInt()
  @Min(FLOOR_LIMITS.fixtureSizeMin)
  @Max(FLOOR_LIMITS.fixtureSizeMax)
  width: number;

  @IsInt()
  @Min(FLOOR_LIMITS.fixtureSizeMin)
  @Max(FLOOR_LIMITS.fixtureSizeMax)
  height: number;

  @IsInt()
  @Min(FLOOR_LIMITS.rotationMin)
  @Max(FLOOR_LIMITS.rotationMax)
  rotation: number;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(FLOOR_LIMITS.fixtureLabelMax)
  label?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsIn(FLOOR_FIXTURE_COLORS)
  color?: FloorFixtureColor | null;
}

/**
 * `PUT …/floor-areas/:areaId/layout`: one atomic save of the editor.
 *
 * - `expectedVersion` is the area's `layoutVersion` when the editor loaded
 *   it; a different current version is a 409 `FLOOR_LAYOUT_CONFLICT`.
 * - `tables` are the tables to place in this area (ids of this business).
 *   Tables of the area left out are untouched.
 * - `fixtures` is the full set: ones missing from it are deleted, ones
 *   without an id are created, array order is draw order.
 */
export class SaveFloorLayoutDto {
  @IsInt()
  @Min(0)
  expectedVersion: number;

  @IsArray()
  @ArrayMaxSize(FLOOR_LIMITS.tablesPerLayoutMax)
  @ValidateNested({ each: true })
  @Type(() => FloorLayoutTableDto)
  tables: FloorLayoutTableDto[];

  @IsArray()
  @ArrayMaxSize(FLOOR_LIMITS.fixturesPerAreaMax)
  @ValidateNested({ each: true })
  @Type(() => FloorLayoutFixtureDto)
  fixtures: FloorLayoutFixtureDto[];
}
