import {
  defaultSeatLayout,
  type FloorFixtureKind,
  type TableSeatLayout,
  type TableSide,
} from './floor-plan';
import type { TableShape } from './statuses';

/**
 * Floor-plan geometry for the canvas and the editor (tables-brief §4.2,
 * §4.5), on top of the shared rules in `floor-plan.ts` (default sizes, seat
 * layouts, limits). The canvas works in **centres**: `x, y` here are the
 * centre of an object, rotation in degrees clockwise about it. The API
 * stores the top-left of the unrotated box; client-core converts at the edge.
 */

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

export const TABLE_SHAPE_LABELS: Readonly<Record<TableShape, string>> = {
  round: 'Round',
  square: 'Square',
  rectangle: 'Rectangle',
  oval: 'Oval',
  booth: 'Booth',
  high_top: 'High-top',
};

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

/**
 * Where to draw each seat (TBL-FR-41): round, oval and high-top tables
 * evenly round the edge (stools on high-tops); squares and rectangles per
 * side from the stored `seatLayout` or `defaultSeatLayout`; booth sides in
 * `benchSides` as one bench each, any other side as chairs.
 */
export function chairPositions(shape: string, capacity: number, size: Size, layout?: TableSeatLayout | null): Chair[] {
  const c = Math.max(0, Math.round(capacity));
  const hw = size.width / 2;
  const hh = size.height / 2;
  const off = CHAIR.gap + CHAIR.depth / 2;
  const out: Chair[] = [];
  const l = layout ?? defaultSeatLayout(shape, c);
  if (!l) {
    const kind = shape === 'high_top' ? 'stool' : 'chair';
    const extra = kind === 'stool' ? CHAIR.stool / 2 - CHAIR.depth / 2 : 0;
    for (let i = 0; i < c; i++) {
      const a = (i / c) * Math.PI * 2 - Math.PI / 2;
      out.push({ x: Math.cos(a) * (hw + off + extra), y: Math.sin(a) * (hh + off + extra), angle: (a * 180) / Math.PI + 90, kind });
    }
    return out;
  }
  const benches = new Set<TableSide>(shape === 'booth' ? (l.benchSides ?? []) : []);
  const place = (side: TableSide, n: number) => {
    if (!n) return;
    if (benches.has(side)) {
      const horizontal = side === 'top' || side === 'bottom';
      const length = horizontal ? size.width : size.height;
      if (side === 'top') out.push({ x: 0, y: -(hh + off), angle: 0, kind: 'bench', length });
      if (side === 'bottom') out.push({ x: 0, y: hh + off, angle: 180, kind: 'bench', length });
      if (side === 'left') out.push({ x: -(hw + off), y: 0, angle: -90, kind: 'bench', length });
      if (side === 'right') out.push({ x: hw + off, y: 0, angle: 90, kind: 'bench', length });
      return;
    }
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / (n + 1);
      if (side === 'top') out.push({ x: -hw + t * size.width, y: -(hh + off), angle: 0, kind: 'chair' });
      if (side === 'bottom') out.push({ x: -hw + t * size.width, y: hh + off, angle: 180, kind: 'chair' });
      if (side === 'left') out.push({ x: -(hw + off), y: -hh + t * size.height, angle: -90, kind: 'chair' });
      if (side === 'right') out.push({ x: hw + off, y: -hh + t * size.height, angle: 90, kind: 'chair' });
    }
  };
  place('top', l.top);
  place('right', l.right);
  place('bottom', l.bottom);
  place('left', l.left);
  return out;
}

/** The API's top-left box ↔ the canvas's centre. */
export const centreOf = (b: { x: number; y: number; width: number; height: number }): Point => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2,
});
export const topLeftOf = (o: { x: number; y: number; width: number; height: number }): Point => ({
  x: o.x - o.width / 2,
  y: o.y - o.height / 2,
});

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
