import { ApiProperty } from '@nestjs/swagger';
import type { FloorFixtureColor, FloorFixtureKind } from '@ocopus/domain';

/** A stored fixture. */
export class FloorFixtureResponseDto {
  id: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  areaId: string;
  kind: FloorFixtureKind;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees clockwise about the centre, 0–359. */
  rotation: number;
  label: string | null;
  /** Semantic token key; null = the kind's default. */
  color: FloorFixtureColor | null;
  /** Draw order within the area. */
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

/** An area as stored, without its contents. */
export class FloorAreaFieldsDto {
  id: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  name: string;
  sortOrder: number;
  /** Canvas size in layout units. */
  width: number;
  height: number;
  gridSize: number;
  backgroundImageUrl: string | null;
  backgroundOpacity: number;
  backgroundScale: number;
  backgroundOffsetX: number;
  backgroundOffsetY: number;
  backgroundLocked: boolean;
  /** Send this as `expectedVersion` on `PUT …/layout`. */
  layoutVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * An area with its tables and fixtures. Each table is the `GET /tables` row
 * (status, today's reservations, `currentSession` with live `currentTotal`)
 * plus `areaId`, `rotation`, `seatLayout` and a `dimensions` that is always
 * set (derived with `defaultTableSize` when the table has none stored).
 */
export class FloorAreaResponseDto extends FloorAreaFieldsDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  tables: Record<string, unknown>[];

  fixtures: FloorFixtureResponseDto[];
}

/** `GET …/floor-areas`. */
export class FloorAreaListResponseDto {
  areas: FloorAreaResponseDto[];

  /** Tables with no area (only rows written outside the API). */
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  unassignedTables: Record<string, unknown>[];
}

/** `{ area }` from the single-area routes. */
export class FloorAreaEnvelopeDto {
  area: FloorAreaResponseDto;
}

/** `{ fixture }` from the fixture routes. */
export class FloorFixtureEnvelopeDto {
  fixture: FloorFixtureResponseDto;
}

export class FloorPlanMessageDto {
  message: string;
}
