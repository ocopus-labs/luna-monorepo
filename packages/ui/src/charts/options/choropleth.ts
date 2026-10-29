/**
 * The choropleth's model (VIZ-6): a figure per place, coloured on one tone's
 * stepped ramp (or diverging around a real midpoint), laid out at the box's
 * width before anything is drawn:
 *
 * - each caller row is matched to a region by its code (`regionResolver`);
 *   a place the map doesn't have, or a figure it can't draw, is named in
 *   the note;
 * - **zero is not "no data"**: a place with 0 gets the faintest tone, a
 *   place without a row the quiet grey, each in the scale;
 * - a region big enough for its name carries it; one too small to see gets a
 *   callout (dot + name beside the map, `geo-labels.ts`). The small UTs
 *   (Chandigarh, Delhi, Puducherry, Lakshadweep, DNH&DD) always stay
 *   reachable: their dot takes a tap and they are in the ranked list;
 * - the ranked list (highest first) names every place with a figure.
 *
 * Plain data, no runtime import.
 */
import type { ChartAccent } from '../engine/theme-kit';
import { matrixScale, rampFill, type MatrixScale } from './matrix';
import type { SceneFill, TextInk, TextWidth } from './scene';
import { inkOn } from './scene';
import {
  boundsAspect,
  fitFrame,
  measureRegions,
  projectedBounds,
  projectionFor,
  type GeoAsset,
  type GeoRegion,
  type MapFrame,
  ringHas,
  type RegionShape,
  type XY,
} from './geo-shape';
import { regionResolver } from './geo-resolve';
import { DOT_R, labelRect, placeCallouts, Placer, type PlacedCallout } from './geo-labels';

export interface GeoDatum {
  /** A code (`IN-MH`, an LGD code, `AE`) or a common name ("Orissa"). */
  place: string;
  value: number | null;
  /** The figure as the tooltip, list and table say it ("₹4,20,000"). */
  display: string;
  /** A shorter figure for a callout ("₹4.2L"). */
  short?: string;
}

export interface ChoroplethInput {
  asset: GeoAsset;
  /** Only this state's districts (`IN-MH`), for the districts map. */
  within?: string | null;
  data: readonly GeoDatum[];
  tone: ChartAccent;
  min?: number;
  max?: number;
  midpoint?: number;
  selected?: string | null;
}

export interface MapRegionDraw {
  id: string;
  name: string;
  /** The callout's name. */
  short: string;
  /** Always a callout when small (a union territory on India's states map). */
  keep: boolean;
  fill: SceneFill;
  /** Index of the caller row drawn here. */
  row: number | null;
  undetermined: boolean;
  selected: boolean;
}

export interface MapLabel {
  id: string;
  text: string;
  at: XY;
  ink: TextInk;
}

export interface RankedPlace {
  id: string;
  name: string;
  row: number;
  value: number;
  fill: SceneFill;
}

export interface ChoroplethModel {
  width: number;
  height: number;
  frame: MapFrame;
  regions: MapRegionDraw[];
  labels: MapLabel[];
  callouts: (PlacedCallout & { fill: SceneFill })[];
  ranked: RankedPlace[];
  scale: MatrixScale;
  /** Caller places the map hasn't got. */
  unknown: string[];
  /** Places whose figure couldn't be drawn (not finite, or below zero on a sequential ramp). */
  invalid: string[];
  shows: { none: boolean; zero: boolean };
}

/** A region's px area under which it is a callout (about 12 × 12 px). */
export const SMALL_AREA = 144;
/** …or narrower or shorter than this. */
export const SMALL_SIDE = 9;
export const MIN_HEIGHT = 220;
export const MAX_HEIGHT = 560;
/** The faint tone of a zero, apart from the "no data" grey. */
export const ZERO_ALPHA = 0.1;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The regions a map draws: one state's districts with `within`. */
export function drawnRegions(asset: GeoAsset, within?: string | null): GeoRegion[] {
  if (!within || asset.name !== 'india-districts') return asset.regions;
  return asset.regions.filter((r) => r.state === within);
}

interface Matched {
  byRegion: Map<string, number>;
  unknown: string[];
  invalid: string[];
}

/** A figure the ramp can draw: finite, and not below zero unless the ramp diverges. */
function drawable(v: number, diverging: boolean): boolean {
  return finite(v) && (diverging || v >= 0);
}

/** Caller rows → regions (the last row for a place wins), and what couldn't be placed or drawn. */
export function matchRows(
  asset: GeoAsset,
  regions: readonly GeoRegion[],
  data: readonly GeoDatum[],
  diverging: boolean,
): Matched {
  const resolve = regionResolver(asset);
  const drawn = new Set(regions.map((r) => r.id));
  const out: Matched = { byRegion: new Map(), unknown: [], invalid: [] };
  data.forEach((d, i) => {
    const id = resolve(d.place);
    if (!id || !drawn.has(id)) return void out.unknown.push(d.place);
    if (d.value === null) return;
    if (!drawable(d.value, diverging)) return void out.invalid.push(d.place);
    out.byRegion.set(id, i);
  });
  return out;
}

function fillOf(v: number, scale: MatrixScale, tone: ChartAccent): SceneFill {
  if (scale.midpoint === null && v === 0) return { kind: 'tone', tone, alpha: ZERO_ALPHA };
  return rampFill(v, scale, tone);
}

function regionDraws(
  regions: readonly GeoRegion[],
  m: Matched,
  data: readonly GeoDatum[],
  ctx: { scale: MatrixScale; tone: ChartAccent; selected?: string | null },
): MapRegionDraw[] {
  return regions.map((r) => {
    const row = m.byRegion.get(r.id) ?? null;
    const v = row === null ? null : (data[row]?.value as number);
    return {
      id: r.id,
      name: r.name,
      short: r.short ?? r.name,
      keep: !!r.ut,
      fill: v === null ? { kind: 'muted' } : fillOf(v, ctx.scale, ctx.tone),
      row,
      undetermined: !!r.undetermined,
      selected: !!ctx.selected && ctx.selected === r.id,
    };
  });
}

/** Too small to see at this size: a callout instead. */
export function isSmall(s: RegionShape | undefined): boolean {
  return !s || s.area < SMALL_AREA || s.box.w < SMALL_SIDE || s.box.h < SMALL_SIDE;
}

/** Which regions get a callout: small ones with a figure, and every small union territory. */
function calloutRegions(
  draws: readonly MapRegionDraw[],
  shapes: ReadonlyMap<string, RegionShape>,
): MapRegionDraw[] {
  return draws.filter(
    (d) => !d.undetermined && (d.keep || d.row !== null) && isSmall(shapes.get(d.id)),
  );
}

function fitAt(regions: readonly GeoRegion[], o: { asset: GeoAsset; width: number }) {
  const projection = projectionFor(o.asset.name);
  const bounds = projectedBounds(regions, projection);
  const height = Math.min(
    MAX_HEIGHT,
    Math.max(MIN_HEIGHT, Math.round(o.width * boundsAspect(bounds))),
  );
  const frame = fitFrame(bounds, projection, {
    left: 4,
    top: 4,
    width: o.width - 8,
    height: height - 8,
  });
  return { frame, height, shapes: measureRegions(regions, frame) };
}

/** A label's box sits inside the region's biggest part (its corners and mid-edges). */
function insideRing(
  ring: readonly XY[],
  r: { x: number; y: number; w: number; h: number },
): boolean {
  const xs = [r.x - 2, r.x + r.w / 2, r.x + r.w + 2];
  const ys = [r.y + 2, r.y + r.h - 2];
  return xs.every((x) => ys.every((y) => ringHas(ring, [x, y])));
}

/** Regions that may carry their name inside: with a figure, big enough, biggest first. */
function labelCandidates(
  draws: readonly MapRegionDraw[],
  shapes: ReadonlyMap<string, RegionShape>,
): [MapRegionDraw, RegionShape][] {
  const area = (d: MapRegionDraw) => shapes.get(d.id)?.area ?? 0;
  return draws
    .filter((d) => !d.undetermined && d.row !== null && !isSmall(shapes.get(d.id)))
    .sort((a, b) => area(b) - area(a))
    .map((d) => [d, shapes.get(d.id) as RegionShape]);
}

const dotBox = ([x, y]: XY) => ({ x: x - DOT_R, y: y - DOT_R, w: DOT_R * 2, h: DOT_R * 2 });

/** Names inside the regions that have room for them, biggest region first. */
function regionLabels(
  draws: readonly MapRegionDraw[],
  shapes: ReadonlyMap<string, RegionShape>,
  o: { tw: TextWidth; box: { x: number; y: number; w: number; h: number }; blockers: XY[] },
): MapLabel[] {
  const placer = new Placer(o.box, o.blockers.map(dotBox));
  const fits = (d: MapRegionDraw, s: RegionShape) => {
    const r = labelRect(o.tw, d.name, s.anchor, 'center');
    return insideRing(s.ring, r) && placer.tryPlace(r);
  };
  return labelCandidates(draws, shapes)
    .filter(([d, s]) => fits(d, s))
    .map(([d, s]) => ({
      id: d.id,
      text: d.name,
      at: s.anchor,
      ink: inkOn(d.fill.kind === 'tone' ? d.fill.alpha : 0),
    }));
}

function rankedPlaces(draws: readonly MapRegionDraw[], data: readonly GeoDatum[]): RankedPlace[] {
  return draws
    .filter((d) => d.row !== null)
    .map((d) => ({
      id: d.id,
      name: d.name,
      row: d.row as number,
      value: data[d.row as number]?.value as number,
      fill: d.fill,
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}

/** The whole choropleth at `width` px (the height follows the map's shape). */
export function choroplethModel(
  input: ChoroplethInput,
  width: number,
  tw: TextWidth,
): ChoroplethModel {
  const regions = drawnRegions(input.asset, input.within);
  const mid = finite(input.midpoint) ? input.midpoint : null;
  const matched = matchRows(input.asset, regions, input.data, mid !== null);
  const values = [...matched.byRegion.values()].map((i) => input.data[i]?.value as number);
  const scale = matrixScale({
    cells: [values.map((value) => ({ value, display: '' }))],
    min: input.min,
    max: input.max,
    midpoint: input.midpoint,
  });
  const draws = regionDraws(regions, matched, input.data, {
    scale,
    tone: input.tone,
    selected: input.selected,
  });
  const lay = fitAt(regions, { asset: input.asset, width });
  const f = lay.frame;
  const placed = placeCallouts(
    calloutRegions(draws, lay.shapes).map((d) => ({
      id: d.id,
      anchor: (lay.shapes.get(d.id)?.anchor ?? [0, 0]) as XY,
    })),
    { x: 0, y: 0, w: width, h: lay.height },
  );
  const fills = new Map(draws.map((d) => [d.id, d.fill]));
  return {
    width,
    height: lay.height,
    frame: f,
    regions: draws,
    labels: regionLabels(draws, lay.shapes, {
      tw,
      box: { x: f.left, y: f.top, w: f.width, h: f.height },
      blockers: placed.map((c) => c.at),
    }),
    callouts: placed.map((c) => ({ ...c, fill: fills.get(c.id) ?? { kind: 'muted' } })),
    ranked: rankedPlaces(draws, input.data),
    scale,
    unknown: matched.unknown,
    invalid: matched.invalid,
    shows: {
      none: draws.some((d) => d.row === null && !d.undetermined),
      zero: mid === null && values.some((v) => v === 0),
    },
  };
}
