/**
 * The point map's model (VIZ-6): outlets or customers **by city** (never a
 * person's address), each a dot whose **area** is its figure, on a quiet base
 * map. Laid out at the box's width before drawing:
 *
 * - dots that would overlap at this size join one **cluster** (same group
 *   only): its area is the sum, its name "Mumbai +3", its tooltip lists
 *   what it holds;
 * - a name goes beside its dot (right, left, above, below) only where the
 *   measured box is free, biggest first; the ranked list names every place;
 * - a place without a usable location, or off this map, is named in the note.
 *
 * Plain data, no runtime import.
 */
import type { ChartAccent } from '../engine/theme-kit';
import { besideLabel, dotRect, Placer, type SideLabel } from './geo-labels';
import {
  boundsAspect,
  fitFrame,
  projectedBounds,
  projectionFor,
  toPx,
  type GeoAsset,
  type GeoRegion,
  type MapFrame,
  type XY,
} from './geo-shape';
import { drawnRegions, MAX_HEIGHT, MIN_HEIGHT } from './choropleth';
import type { TextWidth } from './scene';

export interface MapPoint {
  id: string;
  /** The place ("Andheri", "Pune"). */
  label: string;
  lat: number;
  lon: number;
  value: number;
  display: string;
  /** A key of `groups` (outlet kind, channel): its own colour, clustered apart. */
  group?: string;
}

export interface MapGroup {
  key: string;
  label: string;
  tone: ChartAccent;
}

export interface PointBubble {
  id: string;
  /** Indices into the caller's points, biggest first. */
  members: number[];
  at: XY;
  r: number;
  value: number;
  tone: ChartAccent;
  /** "Mumbai" or "Mumbai +3". */
  name: string;
  label: SideLabel | null;
}

export interface PointModel {
  width: number;
  height: number;
  frame: MapFrame;
  regions: GeoRegion[];
  bubbles: PointBubble[];
  /** Valid points, biggest first (the ranked list and the read-out). */
  ranked: number[];
  /** No usable location (or figure): named in the note. */
  invalid: string[];
  /** Outside this map's box. */
  outside: string[];
}

export const R_MIN = 3;
/** The biggest dot, by box width. */
export function maxRadius(width: number): number {
  return Math.max(10, Math.min(22, width / 30));
}
/** Two dots closer than this share of their radii join one cluster. */
const MERGE = 0.9;
const MAX_LABELS = 14;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function validPoint(p: MapPoint): boolean {
  return (
    finite(p.lat) &&
    finite(p.lon) &&
    Math.abs(p.lat) <= 90 &&
    Math.abs(p.lon) <= 180 &&
    finite(p.value) &&
    p.value > 0
  );
}

/** Area-true radius of a figure against the biggest. */
export function radiusOf(v: number, top: number, rMax: number): number {
  return top > 0 ? Math.max(R_MIN, rMax * Math.sqrt(v / top)) : R_MIN;
}

export function frameFor(asset: GeoAsset, regions: readonly GeoRegion[], width: number) {
  const projection = projectionFor(asset.name);
  const bounds = projectedBounds(regions, projection);
  const height = Math.min(
    MAX_HEIGHT,
    Math.max(MIN_HEIGHT, Math.round(width * boundsAspect(bounds))),
  );
  return {
    frame: fitFrame(bounds, projection, { left: 4, top: 4, width: width - 8, height: height - 8 }),
    height,
  };
}

interface Cluster {
  members: number[];
  x: number;
  y: number;
  value: number;
  group: string;
}

/** Greedy, biggest first: a dot joins the first cluster of its group it would overlap. */
export function clusterPoints(
  points: readonly MapPoint[],
  order: readonly number[],
  px: ReadonlyMap<number, XY>,
  rOf: (v: number) => number,
): Cluster[] {
  const clusters: Cluster[] = [];
  for (const i of order) {
    const p = points[i] as MapPoint;
    const [x, y] = px.get(i) as XY;
    const group = p.group ?? '';
    const hit = clusters.find(
      (c) =>
        c.group === group && Math.hypot(c.x - x, c.y - y) < (rOf(c.value) + rOf(p.value)) * MERGE,
    );
    if (!hit) {
      clusters.push({ members: [i], x, y, value: p.value, group });
      continue;
    }
    const v = hit.value + p.value;
    hit.x = (hit.x * hit.value + x * p.value) / v;
    hit.y = (hit.y * hit.value + y * p.value) / v;
    hit.value = v;
    hit.members.push(i);
  }
  return clusters;
}

interface PointInput {
  asset: GeoAsset;
  within?: string | null;
  points: readonly MapPoint[];
  groups?: readonly MapGroup[];
  tone?: ChartAccent;
  moreText: (name: string, more: number) => string;
}

/** Inside the frame, with 2 px to spare. */
function inFrame(f: MapFrame, [x, y]: XY): boolean {
  return (
    x >= f.left - 2 && x <= f.left + f.width + 2 && y >= f.top - 2 && y <= f.top + f.height + 2
  );
}

/** Each drawable point's px, and the labels of those without a location or off the map. */
function locate(points: readonly MapPoint[], frame: MapFrame) {
  const px = new Map<number, XY>();
  const invalid: string[] = [];
  const outside: string[] = [];
  points.forEach((p, i) => {
    if (!validPoint(p)) return void invalid.push(p.label);
    const at = toPx(frame, [p.lon, p.lat]);
    if (!inFrame(frame, at)) return void outside.push(p.label);
    px.set(i, at);
  });
  return { px, invalid, outside };
}

/** Indices biggest first (ties by name). */
function rankPoints(points: readonly MapPoint[], ids: Iterable<number>): number[] {
  const v = (i: number) => points[i]?.value ?? 0;
  const n = (i: number) => String(points[i]?.label);
  return [...ids].sort((a, b) => v(b) - v(a) || n(a).localeCompare(n(b)));
}

function bubbleOf(
  c: Cluster,
  input: PointInput,
  size: { rOf: (v: number) => number; rMax: number },
): PointBubble {
  const first = input.points[c.members[0] as number] as MapPoint;
  const many = c.members.length > 1;
  const toneOf = new Map((input.groups ?? []).map((g) => [g.key, g.tone]));
  return {
    id: many ? `cluster:${first.id}` : first.id,
    members: c.members,
    at: [c.x, c.y],
    r: Math.min(size.rMax * 1.4, size.rOf(c.value)),
    value: c.value,
    tone: toneOf.get(c.group) ?? input.tone ?? 1,
    name: many ? input.moreText(first.label, c.members.length - 1) : first.label,
    label: null,
  };
}

export function pointModel(input: PointInput, width: number, tw: TextWidth): PointModel {
  const regions = drawnRegions(input.asset, input.within);
  const { frame, height } = frameFor(input.asset, regions, width);
  const { px, invalid, outside } = locate(input.points, frame);
  const ranked = rankPoints(input.points, px.keys());
  const rMax = maxRadius(width);
  const top = input.points[ranked[0] ?? -1]?.value ?? 0;
  const rOf = (v: number) => radiusOf(v, top, rMax);
  const bubbles = clusterPoints(input.points, ranked, px, rOf).map((c) =>
    bubbleOf(c, input, { rOf, rMax }),
  );
  const placer = new Placer({ x: 0, y: 0, w: width, h: height }, bubbles.map(dotRect));
  [...bubbles]
    .sort((a, b) => b.value - a.value)
    .slice(0, MAX_LABELS)
    .forEach((b) => {
      b.label = besideLabel(placer, tw, { ...b, gap: 4 });
    });
  return { width, height, frame, regions, bubbles, ranked, invalid, outside };
}
