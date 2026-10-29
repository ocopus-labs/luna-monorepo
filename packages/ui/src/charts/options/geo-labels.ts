/**
 * Where the VIZ-6 maps put names, measured before drawing so nothing is
 * hidden by collision (ECharts' own `hideOverlap` is never used):
 *
 * - **in place**: a name goes inside its region, or beside its dot, only
 *   where the measured box is free; otherwise it isn't drawn, and the ranked
 *   list beside the map (and the table) names the place anyway;
 * - **callouts**: a place too small to see at this size (Chandigarh, Delhi,
 *   Puducherry, Lakshadweep, DNH&DD) gets a numbered dot on the map, in its
 *   colour, and its number, name and figure in a key under the map (an
 *   inset list: no side columns, so the map keeps the whole width). Dots
 *   that would touch are nudged apart with a leader to their place.
 *
 * Plain data, no runtime import.
 */
import type { TextWidth } from './scene';
import type { XY } from './geo-shape';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Line height of a 12 px map name. */
export const LINE = 16;
const PAD = 2;

export function overlaps(a: Rect, b: Rect, pad = PAD): boolean {
  return (
    a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad
  );
}

/** A label's box, centred on `at` or to one side of it. */
export function labelRect(
  tw: TextWidth,
  text: string,
  at: XY,
  side: 'center' | 'right' | 'left' | 'top' | 'bottom',
  gap = 0,
): Rect {
  const w = tw(text);
  const [x, y] = at;
  switch (side) {
    case 'right':
      return { x: x + gap, y: y - LINE / 2, w, h: LINE };
    case 'left':
      return { x: x - gap - w, y: y - LINE / 2, w, h: LINE };
    case 'top':
      return { x: x - w / 2, y: y - gap - LINE, w, h: LINE };
    case 'bottom':
      return { x: x - w / 2, y: y + gap, w, h: LINE };
    default:
      return { x: x - w / 2, y: y - LINE / 2, w, h: LINE };
  }
}

/** Keeps the rects placed so far; `tryPlace` adds one only where it is free and inside the box. */
export class Placer {
  readonly placed: Rect[] = [];
  constructor(
    private readonly box: Rect,
    blockers: readonly Rect[] = [],
  ) {
    this.placed.push(...blockers);
  }

  fits(r: Rect): boolean {
    const b = this.box;
    const inside = r.x >= b.x && r.y >= b.y && r.x + r.w <= b.x + b.w && r.y + r.h <= b.y + b.h;
    return inside && !this.placed.some((p) => overlaps(p, r));
  }

  tryPlace(r: Rect): boolean {
    if (!this.fits(r)) return false;
    this.placed.push(r);
    return true;
  }
}

export interface CalloutItem {
  id: string;
  anchor: XY;
}

export interface PlacedCallout extends CalloutItem {
  /** Its number on the map and in the key under it (1, 2, …). */
  n: number;
  /** Where its numbered dot is drawn: on the place, or nudged off a neighbour's dot. */
  at: XY;
}

/** A callout dot's radius (it holds a one- or two-digit number). */
export const DOT_R = 7;

/** Nudges, nearest first: around the place, one dot apart. */
const NUDGES: XY[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
  const a = (k * Math.PI) / 4 - Math.PI / 2;
  return [Math.cos(a), Math.sin(a)];
});

/**
 * Numbers the callouts in reading order (top to bottom, then left to right)
 * and keeps their dots apart: a dot that would touch one already placed
 * moves one dot away (a leader joins it to its place), further out if
 * needed, never outside the box.
 */
export function placeCallouts(items: readonly CalloutItem[], box: Rect): PlacedCallout[] {
  const order = [...items].sort((a, b) => a.anchor[1] - b.anchor[1] || a.anchor[0] - b.anchor[0]);
  const placed: PlacedCallout[] = [];
  const inBox = ([x, y]: XY) =>
    x - DOT_R >= box.x &&
    y - DOT_R >= box.y &&
    x + DOT_R <= box.x + box.w &&
    y + DOT_R <= box.y + box.h;
  const apart = ([x, y]: XY) =>
    placed.every((q) => Math.hypot(q.at[0] - x, q.at[1] - y) >= DOT_R * 2 + 2);
  order.forEach((c, i) => {
    const at = nudges(c.anchor).find((p) => inBox(p) && apart(p)) ?? c.anchor;
    placed.push({ ...c, n: i + 1, at });
  });
  return placed;
}

/** The place itself, then rings of positions around it, one dot further out each. */
function nudges([x, y]: XY): XY[] {
  const out: XY[] = [[x, y]];
  for (let ring = 1; ring <= 6; ring++) {
    const d = (DOT_R * 2 + 3) * ring;
    for (const [dx, dy] of NUDGES) out.push([x + dx * d, y + dy * d]);
  }
  return out;
}

/** A name placed beside a dot. */
export interface SideLabel {
  text: string;
  at: XY;
  align: 'left' | 'center' | 'right';
}

const SIDES = ['right', 'left', 'top', 'bottom'] as const;

/** The first free side of a dot (right, left, above, below) for its name, or null. */
export function besideLabel(
  placer: Placer,
  tw: TextWidth,
  dot: { name: string; at: XY; r: number; gap: number },
): SideLabel | null {
  const text = dot.name;
  for (const side of SIDES) {
    const r = labelRect(tw, text, dot.at, side, dot.r + dot.gap);
    if (!placer.tryPlace(r)) continue;
    const align = side === 'right' ? 'left' : side === 'left' ? 'right' : 'center';
    const x = side === 'right' ? r.x : side === 'left' ? r.x + r.w : r.x + r.w / 2;
    return { text, at: [x, r.y + r.h / 2], align };
  }
  return null;
}

/** A dot's box (a blocker for names). */
export function dotRect(d: { at: XY; r: number }): Rect {
  return { x: d.at[0] - d.r, y: d.at[1] - d.r, w: d.r * 2, h: d.r * 2 };
}
