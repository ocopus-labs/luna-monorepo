/**
 * The flow map's model (VIZ-6): what moved between places (DC → stores
 * stock transfers, HQ → outlets), each flow a curved line from where it left
 * to where it arrived, its width the figure, an arrow at the end. A pending
 * flow (in transit) is dashed and has its own legend entry. Laid out at
 * the box's width before drawing:
 *
 * - every place a flow touches is a dot; a hub (`kind`) is bigger;
 * - a place's name goes beside its dot only where the measured box is free,
 *   busiest first; the ranked list names every flow;
 * - a flow from or to a place that isn't listed (or has no location), from
 *   a place to itself, or without a figure above zero, is named in the note.
 *
 * Plain data, no runtime import.
 */
import type { ChartAccent } from '../engine/theme-kit';
import { besideLabel, dotRect, Placer, type SideLabel } from './geo-labels';
import { toPx, type GeoAsset, type GeoRegion, type MapFrame, type XY } from './geo-shape';
import { drawnRegions } from './choropleth';
import { frameFor } from './point-map';
import type { TextWidth } from './scene';

export interface MapPlace {
  id: string;
  label: string;
  lat: number;
  lon: number;
  /** A key of `kinds` ("dc", "store"). */
  kind?: string;
}

export interface MapPlaceKind {
  key: string;
  label: string;
  tone: ChartAccent;
  /** Drawn bigger (a warehouse, HQ). */
  hub?: boolean;
}

export interface MapFlow {
  from: string;
  to: string;
  value: number;
  display: string;
  /** Not arrived yet (in transit): dashed. */
  pending?: boolean;
}

export interface PlaceDot {
  id: string;
  name: string;
  at: XY;
  r: number;
  tone: ChartAccent;
  /** What went out and came in, for the tooltip. */
  out: number;
  in: number;
  label: SideLabel | null;
}

export interface FlowLine {
  /** Index into the caller's flows. */
  index: number;
  from: PlaceDot;
  to: PlaceDot;
  width: number;
  pending: boolean;
}

export interface FlowModel {
  width: number;
  height: number;
  frame: MapFrame;
  regions: GeoRegion[];
  places: PlaceDot[];
  lines: FlowLine[];
  /** Drawn flows, biggest first (indices into the caller's flows). */
  ranked: number[];
  /** "From → To" of flows not drawn, by reason. */
  unknown: string[];
  same: string[];
  invalid: string[];
}

export const W_MIN = 1.25;
export const W_MAX = 6;
const MAX_LABELS = 16;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A flow's line width, linear in its figure (flows are compared by width). */
export function flowWidth(v: number, top: number): number {
  return top > 0 ? W_MIN + (W_MAX - W_MIN) * (v / top) : W_MIN;
}

function placeOk(p: MapPlace | undefined): p is MapPlace {
  return !!p && finite(p.lat) && finite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
}

interface Sorted {
  drawn: number[];
  unknown: string[];
  same: string[];
  invalid: string[];
}

function sortFlows(
  flows: readonly MapFlow[],
  places: ReadonlyMap<string, MapPlace>,
  name: (id: string) => string,
): Sorted {
  const out: Sorted = { drawn: [], unknown: [], same: [], invalid: [] };
  flows.forEach((f, i) => {
    const text = `${name(f.from)} → ${name(f.to)}`;
    if (!placeOk(places.get(f.from)) || !placeOk(places.get(f.to)))
      return void out.unknown.push(text);
    if (f.from === f.to) return void out.same.push(text);
    if (!finite(f.value) || f.value <= 0) return void out.invalid.push(text);
    out.drawn.push(i);
  });
  out.drawn.sort((a, b) => (flows[b]?.value ?? 0) - (flows[a]?.value ?? 0));
  return out;
}

export function flowModel(
  input: {
    asset: GeoAsset;
    within?: string | null;
    places: readonly MapPlace[];
    flows: readonly MapFlow[];
    kinds?: readonly MapPlaceKind[];
  },
  width: number,
  tw: TextWidth,
): FlowModel {
  const regions = drawnRegions(input.asset, input.within);
  const { frame, height } = frameFor(input.asset, regions, width);
  const byId = new Map(input.places.map((p) => [p.id, p]));
  const name = (id: string) => byId.get(id)?.label ?? id;
  const sorted = sortFlows(input.flows, byId, name);
  const kinds = new Map((input.kinds ?? []).map((k) => [k.key, k]));
  const dots = new Map<string, PlaceDot>();
  const dotOf = (id: string): PlaceDot => {
    const hit = dots.get(id);
    if (hit) return hit;
    const p = byId.get(id) as MapPlace;
    const kind = p.kind ? kinds.get(p.kind) : undefined;
    const d: PlaceDot = {
      id,
      name: p.label,
      at: toPx(frame, [p.lon, p.lat]),
      r: kind?.hub ? 6 : 4,
      tone: kind?.tone ?? 'muted',
      out: 0,
      in: 0,
      label: null,
    };
    dots.set(id, d);
    return d;
  };
  const top = input.flows[sorted.drawn[0] ?? -1]?.value ?? 0;
  const lines = sorted.drawn.map((i): FlowLine => {
    const f = input.flows[i] as MapFlow;
    const from = dotOf(f.from);
    const to = dotOf(f.to);
    from.out += f.value;
    to.in += f.value;
    return { index: i, from, to, width: flowWidth(f.value, top), pending: !!f.pending };
  });
  const places = [...dots.values()];
  const placer = new Placer({ x: 0, y: 0, w: width, h: height }, places.map(dotRect));
  [...places]
    .sort((a, b) => b.out + b.in - (a.out + a.in) || a.name.localeCompare(b.name))
    .slice(0, MAX_LABELS)
    .forEach((d) => {
      d.label = besideLabel(placer, tw, { ...d, gap: 3 });
    });
  return {
    width,
    height,
    frame,
    regions,
    places,
    lines,
    ranked: sorted.drawn,
    unknown: sorted.unknown,
    same: sorted.same,
    invalid: sorted.invalid,
  };
}
