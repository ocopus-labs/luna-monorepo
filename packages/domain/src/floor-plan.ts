import { TABLE_SHAPES, type TableShape } from './statuses';
import { TABLE_LIMITS } from './table-flow';

/**
 * Floor plan geometry shared by the API (DTO bounds, layout save) and the web
 * editor (drawing, defaults). Units are abstract layout units, not pixels: the
 * client scales the canvas to fit.
 *
 * Coordinates: a table or fixture's `x, y` is the top-left corner of its
 * unrotated box; `rotation` (degrees, 0–359, clockwise) turns it about its
 * centre. Snapping to `gridSize` or to 15° steps is the client's job; the
 * server stores whatever integers it is sent, within bounds.
 */

/** Bounds and defaults. The DTOs and the web forms use exactly these. */
export const FLOOR_LIMITS = {
  /** Areas (rooms / floors) per business. */
  areasMax: 30,
  areaNameMax: 60,
  canvasWidthMin: 400,
  canvasWidthMax: 10000,
  canvasHeightMin: 300,
  canvasHeightMax: 10000,
  canvasWidthDefault: 1200,
  canvasHeightDefault: 800,
  gridSizeMin: 5,
  gridSizeMax: 200,
  gridSizeDefault: 20,
  backgroundUrlMax: 2048,
  backgroundOpacityDefault: 0.5,
  backgroundScaleMin: 0.05,
  backgroundScaleMax: 20,
  /** Background offset range, either axis. */
  backgroundOffsetMax: 10000,
  rotationMin: 0,
  rotationMax: 359,
  tableSizeMin: 30,
  tableSizeMax: 1000,
  /** Fixtures can be thin (a wall, a window): 2 units. */
  fixtureSizeMin: 2,
  fixtureSizeMax: 10000,
  fixtureLabelMax: 60,
  /** Fixtures in one area, and tables in one layout save. */
  fixturesPerAreaMax: 500,
  tablesPerLayoutMax: 500,
  /** Chairs drawn on one side of a table. */
  seatsPerSideMax: 25,
  sectionMax: 60,
} as const;

/** The area a business gets when it has tables but no named floor. */
export const DEFAULT_FLOOR_AREA_NAME = 'Main floor';

// ── Fixtures ───────────────────────────────────────────────────────────

/** Non-seatable room objects drawn on the plan (`FloorFixture.kind`). */
export const FLOOR_FIXTURE_KINDS = [
  'wall',
  'door',
  'window',
  'bar_counter',
  'service_counter',
  'kitchen_pass',
  'cashier',
  'pillar',
  'plant',
  'stairs',
  'restroom',
  'entrance',
  'label',
  'zone',
] as const;
export type FloorFixtureKind = (typeof FLOOR_FIXTURE_KINDS)[number];

/**
 * Colour keys a fixture may carry: semantic token names from
 * `@ocopus/ui/styles.css`, never a hex. Null means the kind's own default.
 */
export const FLOOR_FIXTURE_COLORS = [
  'muted',
  'border',
  'foreground',
  'primary',
  'info',
  'success',
  'warning',
  'destructive',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
] as const;
export type FloorFixtureColor = (typeof FLOOR_FIXTURE_COLORS)[number];

/** Size a newly placed fixture starts at, per kind (width × height). */
export const DEFAULT_FIXTURE_SIZES: Readonly<
  Record<FloorFixtureKind, { width: number; height: number }>
> = {
  wall: { width: 200, height: 8 },
  door: { width: 80, height: 8 },
  window: { width: 120, height: 6 },
  bar_counter: { width: 320, height: 60 },
  service_counter: { width: 200, height: 50 },
  kitchen_pass: { width: 200, height: 40 },
  cashier: { width: 100, height: 60 },
  pillar: { width: 40, height: 40 },
  plant: { width: 40, height: 40 },
  stairs: { width: 120, height: 160 },
  restroom: { width: 120, height: 120 },
  entrance: { width: 120, height: 20 },
  label: { width: 160, height: 40 },
  zone: { width: 400, height: 300 },
};

export function isFloorFixtureKind(value: unknown): value is FloorFixtureKind {
  return typeof value === 'string' && (FLOOR_FIXTURE_KINDS as readonly string[]).includes(value);
}

export function isTableShape(value: unknown): value is TableShape {
  return typeof value === 'string' && (TABLE_SHAPES as readonly string[]).includes(value);
}

// ── Seat layout ────────────────────────────────────────────────────────

export const TABLE_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type TableSide = (typeof TABLE_SIDES)[number];

/**
 * How chairs sit around a table, in its unrotated frame. Per-side counts sum
 * to the table's `capacity`. `benchSides` (booths only) are drawn as a bench
 * instead of chairs; their counts are the seats on that bench.
 *
 * `null` on a table means "use `defaultSeatLayout`": round, oval and high-top
 * tables (`seatsAround`) spread their chairs evenly round the edge and take
 * no stored layout.
 */
export interface TableSeatLayout {
  top: number;
  right: number;
  bottom: number;
  left: number;
  benchSides?: TableSide[];
}

/** Shapes whose chairs go evenly round the edge, with no per-side layout. */
export const SEATS_AROUND_SHAPES: readonly TableShape[] = ['round', 'oval', 'high_top'];

export function seatsAround(shape: string): boolean {
  return (SEATS_AROUND_SHAPES as readonly string[]).includes(shape);
}

export function seatLayoutTotal(layout: TableSeatLayout): number {
  return layout.top + layout.right + layout.bottom + layout.left;
}

function clampCapacity(capacity: number): number {
  if (!Number.isFinite(capacity)) return TABLE_LIMITS.capacityMin;
  return Math.min(
    TABLE_LIMITS.capacityMax,
    Math.max(TABLE_LIMITS.capacityMin, Math.round(capacity)),
  );
}

/**
 * The chair layout a table gets when none is stored:
 * - round / oval / high-top: `null` (evenly round the edge);
 * - square: one per side round-robin top → bottom → left → right
 *   (4 → 1/1/1/1, 6 → 2/1/2/1);
 * - rectangle: the long sides (top, bottom) carry the seats; from 5 seats one
 *   end gets a head seat and from 6 both do (6 → 2/1/2/1, 8 → 3/1/3/1);
 * - booth: two facing benches, top and bottom, split evenly (top gets the odd
 *   seat). A one-bench booth is the client's choice
 *   (`benchSides: ['top']`, chairs on the bottom).
 */
export function defaultSeatLayout(shape: string, capacity: number): TableSeatLayout | null {
  const seats = clampCapacity(capacity);
  if (seatsAround(shape)) return null;

  if (shape === 'booth') {
    return {
      top: Math.ceil(seats / 2),
      right: 0,
      bottom: Math.floor(seats / 2),
      left: 0,
      benchSides: seats > 1 ? ['top', 'bottom'] : ['top'],
    };
  }

  if (shape === 'rectangle') {
    const ends = seats >= 6 ? 2 : seats === 5 ? 1 : 0;
    const long = seats - ends;
    return {
      top: Math.ceil(long / 2),
      right: ends >= 2 ? 1 : 0,
      bottom: Math.floor(long / 2),
      left: ends >= 1 ? 1 : 0,
    };
  }

  // square (and any unknown shape): round-robin top, bottom, left, right.
  const layout = { top: 0, right: 0, bottom: 0, left: 0 };
  const order: TableSide[] = ['top', 'bottom', 'left', 'right'];
  for (let i = 0; i < seats; i++) layout[order[i % 4]!]++;
  return layout;
}

/**
 * Why a seat layout is invalid for a table, or null when it is fine. A null
 * layout is always fine (the default applies).
 */
export function seatLayoutError(
  shape: string,
  capacity: number,
  layout: TableSeatLayout | null | undefined,
): string | null {
  if (layout == null) return null;
  if (seatsAround(shape)) {
    return `A ${shape} table spreads its seats round the edge; send seatLayout as null.`;
  }
  for (const side of TABLE_SIDES) {
    const n = layout[side];
    if (!Number.isInteger(n) || n < 0 || n > FLOOR_LIMITS.seatsPerSideMax) {
      return `seatLayout.${side} must be a whole number from 0 to ${FLOOR_LIMITS.seatsPerSideMax}.`;
    }
  }
  const total = seatLayoutTotal(layout);
  if (total !== capacity) {
    return `seatLayout seats (${total}) must add up to the table's capacity (${capacity}).`;
  }
  const benches = layout.benchSides ?? [];
  if (benches.length > 0 && shape !== 'booth') {
    return 'Only a booth has benches (seatLayout.benchSides).';
  }
  if (shape === 'booth') {
    if (benches.length < 1 || benches.length > 2) {
      return 'A booth has a bench on one or two sides (seatLayout.benchSides).';
    }
    if (new Set(benches).size !== benches.length) {
      return 'seatLayout.benchSides lists a side twice.';
    }
    for (const side of benches) {
      if (!(TABLE_SIDES as readonly string[]).includes(side)) {
        return `seatLayout.benchSides has an unknown side "${String(side)}".`;
      }
    }
    if (benches.length === 2) {
      const [a, b] = benches;
      const opposite =
        (a === 'top' && b === 'bottom') ||
        (a === 'bottom' && b === 'top') ||
        (a === 'left' && b === 'right') ||
        (a === 'right' && b === 'left');
      if (!opposite) return 'A two-bench booth has its benches on opposite sides.';
    }
  }
  return null;
}

// ── Default size ───────────────────────────────────────────────────────

const CHAIR_PITCH = 40;

function capSize(n: number): number {
  return Math.min(FLOOR_LIMITS.tableSizeMax, Math.max(FLOOR_LIMITS.tableSizeMin, Math.round(n)));
}

/**
 * The footprint (table top, without chairs) a table gets when it has no
 * stored `dimensions`, from its shape and seats. Matches the tables design
 * brief's bands, then grows by one chair pitch (40) per extra seat on a side:
 *
 * | shape | ≤2 | ≤4 | ≤6 | ≤8 | more |
 * |---|---|---|---|---|---|
 * | square | 80² | 100² | 120² | 140² | +20 per 4 seats |
 * | rectangle / oval | 100×80 | 140×90 | 180×90 | 220×100 | +40 wide per 2 seats, 110 deep |
 * | round | ⌀80 | ⌀100 | ⌀120 | ⌀140 | +15 per seat |
 * | booth | 90×70 | 120×80 | 160×80 | 200×90 | +40 wide per 2 seats |
 * | high_top | ⌀60 | ⌀80 | ⌀100 | ⌀110 | +10 per seat |
 *
 * Everything is clamped to `FLOOR_LIMITS.tableSize*`.
 */
export function defaultTableSize(
  shape: string,
  capacity: number,
): { width: number; height: number } {
  const seats = clampCapacity(capacity);
  const square = (n: number) => ({ width: capSize(n), height: capSize(n) });
  const box = (w: number, h: number) => ({ width: capSize(w), height: capSize(h) });

  switch (shape) {
    case 'round': {
      if (seats <= 2) return square(80);
      if (seats <= 4) return square(100);
      if (seats <= 6) return square(120);
      if (seats <= 8) return square(140);
      return square(140 + 15 * (seats - 8));
    }
    case 'high_top': {
      if (seats <= 2) return square(60);
      if (seats <= 4) return square(80);
      if (seats <= 6) return square(100);
      if (seats <= 8) return square(110);
      return square(110 + 10 * (seats - 8));
    }
    case 'rectangle':
    case 'oval': {
      if (seats <= 2) return box(100, 80);
      if (seats <= 4) return box(140, 90);
      if (seats <= 6) return box(180, 90);
      if (seats <= 8) return box(220, 100);
      return box(220 + CHAIR_PITCH * Math.ceil((seats - 8) / 2), 110);
    }
    case 'booth': {
      if (seats <= 2) return box(90, 70);
      if (seats <= 4) return box(120, 80);
      if (seats <= 6) return box(160, 80);
      if (seats <= 8) return box(200, 90);
      return box(200 + CHAIR_PITCH * Math.ceil((seats - 8) / 2), 90);
    }
    default: {
      // square
      if (seats <= 2) return square(80);
      if (seats <= 4) return square(100);
      if (seats <= 6) return square(120);
      if (seats <= 8) return square(140);
      return square(140 + 20 * Math.ceil((seats - 8) / 4));
    }
  }
}

// ── Placement ──────────────────────────────────────────────────────────

export interface FloorBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Why a box does not fit its area's canvas, or null. The unrotated box must
 * lie inside the canvas; a rotated corner may poke past the edge (the client
 * keeps rotated items inside when it snaps).
 */
export function boxOutsideCanvas(
  box: FloorBox,
  canvas: { width: number; height: number },
): string | null {
  if (box.x < 0 || box.y < 0) return 'x and y must be 0 or more.';
  if (box.x + box.width > canvas.width) {
    return `Reaches x ${box.x + box.width}, past the canvas width ${canvas.width}.`;
  }
  if (box.y + box.height > canvas.height) {
    return `Reaches y ${box.y + box.height}, past the canvas height ${canvas.height}.`;
  }
  return null;
}

/** Wrap any number of degrees into 0–359. */
export function normalizeRotation(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  const r = Math.round(degrees) % 360;
  return r < 0 ? r + 360 : r;
}

// ── Realtime ───────────────────────────────────────────────────────────

/** Layout changes on the `/orders` business room. */
export const FLOOR_UPDATED_SOCKET_EVENT = 'floor:updated';

export type FloorUpdateReason =
  | 'layout'
  | 'area_created'
  | 'area_updated'
  | 'area_deleted'
  | 'fixture'
  | 'table';

/**
 * Payload of `floor:updated`, sent after the write committed. Refetch
 * `GET …/floor-areas` (or the one area) when `layoutVersion` is newer than
 * yours; an editor with unsaved changes should warn instead.
 */
export interface FloorUpdatedPayload {
  areaId: string;
  layoutVersion: number;
  reason: FloorUpdateReason;
}
