import { DEFAULT_FLOOR_AREA_NAME, FLOOR_LIMITS } from '@ocopus/domain';

/**
 * The rules of the floor-area backfill in migration
 * `20261007140000_floor_areas_fixtures`, as a pure function so they are
 * unit-tested. The SQL is what runs; keep the two in step.
 *
 * For one business's tables that have no area yet:
 * - each distinct trimmed `position.floor` (first 60 characters) becomes an
 *   area; tables without one go to "Main floor";
 * - "Main floor" sorts first, then the named floors alphabetically;
 * - each canvas is at least 1200 × 800 and grows to hold its furthest table
 *   plus a 40-unit margin, at most 10000; missing dimensions count as 140;
 * - `position.floor` is dropped, `position.section` is kept.
 */

export interface BackfillTableInput {
  id: string;
  position: unknown;
  dimensions: unknown;
}

export interface BackfillArea {
  name: string;
  sortOrder: number;
  width: number;
  height: number;
  tableIds: string[];
}

export const BACKFILL_MISSING_SIZE = 140;
export const BACKFILL_MARGIN = 40;

/** Matches the SQL: only plain non-negative decimals count. */
function num(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(value)) {
    return Number(value);
  }
  return fallback;
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function backfillAreaName(position: unknown): string {
  const floor = obj(position).floor;
  if (typeof floor !== 'string') return DEFAULT_FLOOR_AREA_NAME;
  const name = floor.trim().slice(0, FLOOR_LIMITS.areaNameMax);
  return name === '' ? DEFAULT_FLOOR_AREA_NAME : name;
}

/** The table's `position` without the `floor` key. */
export function positionWithoutFloor(
  position: unknown,
): Record<string, unknown> {
  const rest = { ...obj(position) };
  delete rest.floor;
  return rest;
}

export function planFloorAreaBackfill(
  tables: BackfillTableInput[],
): BackfillArea[] {
  const byName = new Map<
    string,
    { maxX: number; maxY: number; tableIds: string[] }
  >();
  for (const table of tables) {
    const name = backfillAreaName(table.position);
    const pos = obj(table.position);
    const dims = obj(table.dimensions);
    const right = num(pos.x, 0) + num(dims.width, BACKFILL_MISSING_SIZE);
    const bottom = num(pos.y, 0) + num(dims.height, BACKFILL_MISSING_SIZE);
    const entry = byName.get(name) ?? { maxX: 0, maxY: 0, tableIds: [] };
    entry.maxX = Math.max(entry.maxX, right);
    entry.maxY = Math.max(entry.maxY, bottom);
    entry.tableIds.push(table.id);
    byName.set(name, entry);
  }

  const names = [...byName.keys()].sort((a, b) => {
    if (a === DEFAULT_FLOOR_AREA_NAME) return -1;
    if (b === DEFAULT_FLOOR_AREA_NAME) return 1;
    // Postgres orders by the database collation; plain code-point order is
    // what the C collation gives and close enough for a first sort order,
    // which the owner can change.
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const fit = (n: number, min: number) =>
    Math.min(
      FLOOR_LIMITS.canvasWidthMax,
      Math.max(min, Math.ceil(n + BACKFILL_MARGIN)),
    );

  return names.map((name, sortOrder) => {
    const entry = byName.get(name) ?? { maxX: 0, maxY: 0, tableIds: [] };
    return {
      name,
      sortOrder,
      width: fit(entry.maxX, FLOOR_LIMITS.canvasWidthDefault),
      height: fit(entry.maxY, FLOOR_LIMITS.canvasHeightDefault),
      tableIds: entry.tableIds,
    };
  });
}
