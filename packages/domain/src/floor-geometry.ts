/**
 * Floor-plan geometry (tables-brief §4.2, §4.5; the `feat/floor-plan-api`
 * spec). Everything is in layout units (1 unit ≈ 1 cm on a real room), with
 * the origin at the area's top-left and rotation in degrees clockwise about
 * an object's centre. Shared by the API (default sizes), the editor (snap,
 * guides, align) and the plan renderer (chairs), so they never disagree.
 */

export const FLOOR_TABLE_SHAPES = ['round', 'square', 'rectangle', 'oval', 'booth', 'high_top', 'bar'] as const;
export type FloorTableShape = (typeof FLOOR_TABLE_SHAPES)[number];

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

export const FIXTURE_LABELS: Readonly<Record<FloorFixtureKind, string>> = {
  wall: 'Wall',
  door: 'Door',
  window: 'Window',
  bar_counter: 'Bar counter',
  service_counter: 'Service counter',
  kitchen_pass: 'Kitchen pass',
  cashier: 'Cashier',
  pillar: 'Pillar',
  plant: 'Plant',
  stairs: 'Stairs',
  restroom: 'Restroom',
  entrance: 'Entrance',
  label: 'Label',
  zone: 'Zone',
};

export const TABLE_SHAPE_LABELS: Readonly<Record<FloorTableShape, string>> = {
  round: 'Round',
  square: 'Square',
  rectangle: 'Rectangle',
  oval: 'Oval',
  booth: 'Booth',
  high_top: 'High-top',
  bar: 'Bar seats',
};

/** Seats per side, clockwise from the top (`seatLayout` on a table). */
export interface SeatLayout {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** An object on the plan: centre, size and rotation. */
export interface Placed {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const SEAT = 60; // the width one diner takes along a table edge
const DEPTH = 75; // table depth for two facing rows

/**
 * Default table size from shape and seats: a 2-top is visibly smaller than a
 * 4-top, and a 4-top smaller than a 6–8 rectangle. Rounds grow with their
 * circumference; rectangles and booths with seats per long side.
 */
export function defaultTableSize(shape: string, capacity: number): Size {
  const c = Math.max(1, Math.round(capacity));
  switch (shape as FloorTableShape) {
    case 'round': {
      const d = c <= 2 ? 70 : c <= 4 ? 90 : c <= 6 ? 120 : c <= 8 ? 150 : Math.min(240, 150 + (c - 8) * 15);
      return { width: d, height: d };
    }
    case 'oval': {
      const w = Math.max(120, Math.ceil(c / 2) * SEAT + 30);
      return { width: Math.min(360, w), height: c <= 4 ? 80 : 100 };
    }
    case 'square': {
      const s = c <= 2 ? 70 : c <= 4 ? 85 : c <= 8 ? 120 : 150;
      return { width: s, height: s };
    }
    case 'booth':
      return { width: Math.max(110, Math.ceil(c / 2) * SEAT), height: 120 };
    case 'high_top':
      return c <= 2 ? { width: 60, height: 60 } : { width: Math.max(70, Math.ceil(c / 2) * 50), height: 70 };
    case 'bar':
      return { width: Math.max(60, c * 55), height: 50 };
    case 'rectangle':
    default: {
      if (c <= 2) return { width: 80, height: 70 };
      return { width: Math.max(110, Math.ceil(c / 2) * SEAT + 10), height: DEPTH };
    }
  }
}

/** Default size for a fixture kind. */
export function defaultFixtureSize(kind: FloorFixtureKind): Size {
  switch (kind) {
    case 'wall':
      return { width: 300, height: 12 };
    case 'door':
      return { width: 90, height: 90 };
    case 'window':
      return { width: 160, height: 10 };
    case 'bar_counter':
      return { width: 360, height: 60 };
    case 'service_counter':
    case 'kitchen_pass':
      return { width: 200, height: 50 };
    case 'cashier':
      return { width: 120, height: 60 };
    case 'pillar':
      return { width: 40, height: 40 };
    case 'plant':
      return { width: 50, height: 50 };
    case 'stairs':
      return { width: 120, height: 200 };
    case 'restroom':
      return { width: 160, height: 140 };
    case 'entrance':
      return { width: 120, height: 30 };
    case 'zone':
      return { width: 400, height: 300 };
    case 'label':
    default:
      return { width: 140, height: 30 };
  }
}

/**
 * Seats per side when the table has no `seatLayout`. Squares and
 * rectangles fill the long sides first (one per 60 units) and put the rest
 * on the ends; booths are two benches (or one, `top`, for a 1–2 booth);
 * high-tops and bars seat along the front edge.
 */
export function defaultSeatLayout(shape: string, capacity: number, size?: Size): SeatLayout {
  const c = Math.max(0, Math.round(capacity));
  const s = size ?? defaultTableSize(shape, capacity);
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  switch (shape as FloorTableShape) {
    case 'bar':
      return { ...none, bottom: c };
    case 'high_top':
      return c <= 2 ? { ...none, top: Math.min(1, c), bottom: Math.max(0, c - 1) } : { ...none, top: Math.floor(c / 2), bottom: Math.ceil(c / 2) };
    case 'booth':
      return c <= 2 ? { ...none, top: c } : { ...none, top: Math.ceil(c / 2), bottom: Math.floor(c / 2) };
    case 'square': {
      const order: (keyof SeatLayout)[] = ['top', 'bottom', 'left', 'right'];
      const out = { ...none };
      for (let i = 0; i < c; i++) out[order[i % 4]!]++;
      return out;
    }
    default: {
      const perSide = Math.max(1, Math.floor(Math.max(s.width, s.height) / SEAT));
      const long = Math.min(perSide * 2, c);
      const ends = Math.max(0, c - long);
      const horizontal = s.width >= s.height;
      const a = Math.ceil(long / 2);
      const b = Math.floor(long / 2);
      const e1 = Math.ceil(ends / 2);
      const e2 = Math.floor(ends / 2);
      return horizontal ? { top: a, bottom: b, left: e1, right: e2 } : { left: a, right: b, top: e1, bottom: e2 };
    }
  }
}

export interface Chair {
  /** Centre in the table's own frame (origin at the table centre, unrotated). */
  readonly x: number;
  readonly y: number;
  /** Degrees: the chair faces the table. */
  readonly angle: number;
  readonly kind: 'chair' | 'stool' | 'bench';
  /** Bench length (booths); chairs and stools use the standard size. */
  readonly length?: number;
}

export const CHAIR = { width: 34, depth: 24, gap: 8, stool: 24 } as const;

/** Where to draw each seat around a table (round/oval evenly, sides by layout, benches, stools). */
export function chairPositions(shape: string, capacity: number, size: Size, layout?: SeatLayout | null): Chair[] {
  const c = Math.max(0, Math.round(capacity));
  const hw = size.width / 2;
  const hh = size.height / 2;
  const off = CHAIR.gap + CHAIR.depth / 2;
  const out: Chair[] = [];
  if (shape === 'round' || shape === 'oval') {
    for (let i = 0; i < c; i++) {
      const a = (i / c) * Math.PI * 2 - Math.PI / 2;
      out.push({ x: Math.cos(a) * (hw + off), y: Math.sin(a) * (hh + off), angle: (a * 180) / Math.PI + 90, kind: 'chair' });
    }
    return out;
  }
  const l = layout ?? defaultSeatLayout(shape, c, size);
  if (shape === 'booth') {
    const bench = (side: 'top' | 'bottom', n: number) => {
      if (!n) return;
      out.push({ x: 0, y: side === 'top' ? -(hh + off) : hh + off, angle: side === 'top' ? 0 : 180, kind: 'bench', length: size.width });
    };
    bench('top', l.top);
    bench('bottom', l.bottom);
    return out;
  }
  const kind = shape === 'high_top' || shape === 'bar' ? 'stool' : 'chair';
  const place = (side: keyof SeatLayout, n: number) => {
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / (n + 1);
      if (side === 'top') out.push({ x: -hw + t * size.width, y: -(hh + off), angle: 0, kind });
      if (side === 'bottom') out.push({ x: -hw + t * size.width, y: hh + off, angle: 180, kind });
      if (side === 'left') out.push({ x: -(hw + off), y: -hh + t * size.height, angle: -90, kind });
      if (side === 'right') out.push({ x: hw + off, y: -hh + t * size.height, angle: 90, kind });
    }
  };
  place('top', l.top);
  place('right', l.right);
  place('bottom', l.bottom);
  place('left', l.left);
  return out;
}

// ── Transforms ─────────────────────────────────────────────────────────

export function rotatePoint(p: Point, deg: number, about: Point = { x: 0, y: 0 }): Point {
  const r = (deg * Math.PI) / 180;
  const dx = p.x - about.x;
  const dy = p.y - about.y;
  return { x: about.x + dx * Math.cos(r) - dy * Math.sin(r), y: about.y + dx * Math.sin(r) + dy * Math.cos(r) };
}

/** Axis-aligned bounds of a rotated object. */
export function bounds(o: Pick<Placed, 'x' | 'y' | 'width' | 'height' | 'rotation'>): Rect {
  const r = ((o.rotation % 180) + 180) % 180;
  const rad = (r * Math.PI) / 180;
  const w = Math.abs(o.width * Math.cos(rad)) + Math.abs(o.height * Math.sin(rad));
  const h = Math.abs(o.width * Math.sin(rad)) + Math.abs(o.height * Math.cos(rad));
  return { left: o.x - w / 2, top: o.y - h / 2, right: o.x + w / 2, bottom: o.y + h / 2 };
}

export function unionBounds(rects: readonly Rect[]): Rect | null {
  if (!rects.length) return null;
  return rects.reduce((a, b) => ({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }));
}

export const intersects = (a: Rect, b: Rect, gap = 0): boolean =>
  a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;

/** Rotation snapped to 15° unless free; kept in [0, 360). */
export function snapRotation(deg: number, free = false): number {
  const d = free ? Math.round(deg) : Math.round(deg / 15) * 15;
  return ((d % 360) + 360) % 360;
}

export const snapToGrid = (v: number, step: number): number => (step > 0 ? Math.round(v / step) * step : v);

// ── Smart guides ───────────────────────────────────────────────────────

export interface Guide {
  readonly axis: 'x' | 'y';
  /** Position of the guide line on its axis. */
  readonly at: number;
  /** The guide's extent on the other axis. */
  readonly from: number;
  readonly to: number;
}

/**
 * Snap a moving box to the edges and centres of the others (and the grid
 * when nothing is near): returns the adjusted delta and the guides to draw.
 * `threshold` is in layout units (the caller scales it by zoom).
 */
export function snapMove(
  moving: Rect,
  others: readonly Rect[],
  delta: Point,
  options: { threshold: number; grid?: number },
): { dx: number; dy: number; guides: Guide[] } {
  const box = { left: moving.left + delta.x, right: moving.right + delta.x, top: moving.top + delta.y, bottom: moving.bottom + delta.y };
  const xs = [box.left, (box.left + box.right) / 2, box.right];
  const ys = [box.top, (box.top + box.bottom) / 2, box.bottom];
  let bestX: { d: number; at: number; o: Rect } | null = null;
  let bestY: { d: number; at: number; o: Rect } | null = null;
  for (const o of others) {
    for (const t of [o.left, (o.left + o.right) / 2, o.right]) {
      for (const s of xs) {
        const d = t - s;
        if (Math.abs(d) <= options.threshold && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, at: t, o };
      }
    }
    for (const t of [o.top, (o.top + o.bottom) / 2, o.bottom]) {
      for (const s of ys) {
        const d = t - s;
        if (Math.abs(d) <= options.threshold && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, at: t, o };
      }
    }
  }
  const grid = options.grid ?? 0;
  const dx = bestX ? delta.x + bestX.d : grid ? snapToGrid(box.left, grid) - moving.left : delta.x;
  const dy = bestY ? delta.y + bestY.d : grid ? snapToGrid(box.top, grid) - moving.top : delta.y;
  const guides: Guide[] = [];
  if (bestX) {
    const top = Math.min(box.top + (dy - delta.y), bestX.o.top);
    const bottom = Math.max(box.bottom + (dy - delta.y), bestX.o.bottom);
    guides.push({ axis: 'x', at: bestX.at, from: top, to: bottom });
  }
  if (bestY) {
    const left = Math.min(box.left + (dx - delta.x), bestY.o.left);
    const right = Math.max(box.right + (dx - delta.x), bestY.o.right);
    guides.push({ axis: 'y', at: bestY.at, from: left, to: right });
  }
  return { dx, dy, guides };
}

// ── Align and distribute ───────────────────────────────────────────────

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** New centres for `items` aligned to their shared bounds. */
export function align(items: readonly Placed[], mode: AlignMode): Map<string, Point> {
  const out = new Map<string, Point>();
  const all = unionBounds(items.map(bounds));
  if (!all) return out;
  for (const o of items) {
    const b = bounds(o);
    let { x, y } = o;
    if (mode === 'left') x += all.left - b.left;
    if (mode === 'right') x += all.right - b.right;
    if (mode === 'center') x = (all.left + all.right) / 2;
    if (mode === 'top') y += all.top - b.top;
    if (mode === 'bottom') y += all.bottom - b.bottom;
    if (mode === 'middle') y = (all.top + all.bottom) / 2;
    out.set(o.id, { x, y });
  }
  return out;
}

/** Equal gaps between items along an axis (first and last stay put). */
export function distribute(items: readonly Placed[], axis: 'x' | 'y'): Map<string, Point> {
  const out = new Map<string, Point>();
  if (items.length < 3) return out;
  const sorted = [...items].sort((a, b) => (axis === 'x' ? a.x - b.x : a.y - b.y));
  const size = (o: Placed) => {
    const b = bounds(o);
    return axis === 'x' ? b.right - b.left : b.bottom - b.top;
  };
  const first = bounds(sorted[0]!);
  const last = bounds(sorted[sorted.length - 1]!);
  const span = axis === 'x' ? last.right - first.left : last.bottom - first.top;
  const used = sorted.reduce((n, o) => n + size(o), 0);
  const gap = (span - used) / (sorted.length - 1);
  let cursor = axis === 'x' ? first.left : first.top;
  for (const o of sorted) {
    const s = size(o);
    const centre = cursor + s / 2;
    out.set(o.id, axis === 'x' ? { x: centre, y: o.y } : { x: o.x, y: centre });
    cursor += s + gap;
  }
  return out;
}

/** Centres for `count` tables in a grid of `cols`, starting at `origin`, with `gap` between footprints. */
export function gridPlacement(count: number, cols: number, size: Size, origin: Point, gap = 120): Point[] {
  const out: Point[] = [];
  const c = Math.max(1, cols);
  for (let i = 0; i < count; i++) {
    out.push({
      x: origin.x + (i % c) * (size.width + gap) + size.width / 2,
      y: origin.y + Math.floor(i / c) * (size.height + gap) + size.height / 2,
    });
  }
  return out;
}

/** Keep an object's centre so its bounds stay inside the area. */
export function clampInside(o: Placed, area: Size): Point {
  const b = bounds(o);
  const w = b.right - b.left;
  const h = b.bottom - b.top;
  return {
    x: Math.min(area.width - w / 2, Math.max(w / 2, o.x)),
    y: Math.min(area.height - h / 2, Math.max(h / 2, o.y)),
  };
}
