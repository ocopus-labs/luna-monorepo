/**
 * Map geometry for the VIZ-6 maps: the parsed assets, the projections, the
 * fit of a map into its box, and each place's size and label point **in px
 * at this box size**, so the builders know before drawing which places are
 * too small to see or to hold a name (measure, then draw).
 *
 * The projection is ours and ECharts gets the same one (`geo.projection`)
 * with the box we computed (`left/top/width/height`, the projected aspect),
 * so a px here is a px on the canvas.
 *
 * Plain data, no runtime import.
 */
import { indiaState } from '../geo/regions';

export type GeoMapName = 'india-states' | 'india-districts' | 'world';
export type LonLat = readonly [number, number];
export type XY = [number, number];
type Ring = LonLat[];
type Polygon = Ring[];

export interface GeoRegion {
  id: string;
  name: string;
  /** A shorter name for a callout (the states' table). */
  short?: string;
  /** A union territory: on India's states map it always stays reachable (a callout when small). */
  ut?: boolean;
  /** An inter-state tract whose boundary the Survey of India leaves undetermined. */
  undetermined?: boolean;
  /** A district's state (ISO 3166-2:IN). */
  state?: string;
  polygons: Polygon[];
}

export interface GeoAsset {
  name: GeoMapName;
  regions: GeoRegion[];
}

interface RawFeature {
  id?: string | number;
  properties?: { id?: string | number; name?: string; kind?: string; state?: string };
  geometry?: { type: string; coordinates: unknown } | null;
}

function polygonsOf(g: RawFeature['geometry']): Polygon[] {
  if (!g) return [];
  if (g.type === 'Polygon') return [g.coordinates as Polygon];
  if (g.type === 'MultiPolygon') return g.coordinates as Polygon[];
  return [];
}

const flag = <K extends string>(key: K, on: unknown) =>
  (on ? { [key]: true } : {}) as Partial<Record<K, true>>;

/** What India's states table adds to a state's region: its own name, a short name, UT. */
function stateFacts(map: GeoMapName, id: string): Partial<GeoRegion> {
  const state = map === 'india-states' ? indiaState(id) : undefined;
  if (!state) return {};
  return {
    name: state.name,
    ...(state.short ? { short: state.short } : {}),
    ...flag('ut', state.ut),
  };
}

/** One feature as a region, or null without an id or a shape. */
function regionOf(map: GeoMapName, f: RawFeature): GeoRegion | null {
  const p = f.properties ?? {};
  const id = String(p.id ?? f.id ?? '');
  const polygons = polygonsOf(f.geometry);
  if (!id || !polygons.length) return null;
  return {
    id,
    name: p.name ?? id,
    ...flag('undetermined', p.kind === 'undetermined'),
    ...(p.state ? { state: p.state } : {}),
    ...stateFacts(map, id),
    polygons,
  };
}

/** A GeoJSON FeatureCollection as the maps read it (features without a shape are left out). */
export function parseGeo(name: GeoMapName, json: unknown): GeoAsset {
  const features = (json as { features?: RawFeature[] } | null)?.features ?? [];
  const regions = features.map((f) => regionOf(name, f)).filter((r): r is GeoRegion => !!r);
  return { name, regions };
}

/** The GeoJSON ECharts registers for these regions (one `within` state's districts, say). */
export function toGeoJson(regions: readonly GeoRegion[]) {
  return {
    type: 'FeatureCollection' as const,
    features: regions.map((r) => ({
      type: 'Feature' as const,
      properties: { id: r.id, name: r.name },
      geometry: { type: 'MultiPolygon' as const, coordinates: r.polygons },
    })),
  };
}

// ---------------------------------------------------------------- projection

export interface Projection {
  project(p: LonLat): XY;
  unproject(p: readonly number[]): XY;
}

const RAD = Math.PI / 180;

/** Equirectangular at India's mid-latitude (23° N): shapes read as on a school atlas. */
const INDIA_COS = Math.cos(23 * RAD);
const india: Projection = {
  project: ([lon, lat]) => [lon * INDIA_COS, -lat],
  unproject: ([x = 0, y = 0]) => [x / INDIA_COS, -y],
};

// Equal Earth (Šavrič, Patterson, Jenny 2018): equal-area, so a country's
// colour covers its true share of the page.
const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;
const M = Math.sqrt(3) / 2;
function eeY(th: number): number {
  const t2 = th * th;
  const t6 = t2 * t2 * t2;
  return th * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
}
function eeDy(th: number): number {
  const t2 = th * th;
  const t6 = t2 * t2 * t2;
  return A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2);
}
const world: Projection = {
  project: ([lon, lat]) => {
    const th = Math.asin(M * Math.sin(lat * RAD));
    return [((lon * RAD * Math.cos(th)) / (M * eeDy(th))) * 60, -eeY(th) * 60];
  },
  unproject: ([x = 0, y = 0]) => {
    const yy = -y / 60;
    let th = yy / A1;
    for (let i = 0; i < 12; i++) th -= (eeY(th) - yy) / eeDy(th);
    const lon = ((x / 60) * M * eeDy(th)) / Math.cos(th) / RAD;
    return [lon, Math.asin(Math.sin(th) / M) / RAD];
  },
};

export function projectionFor(map: GeoMapName): Projection {
  return map === 'world' ? world : india;
}

// ---------------------------------------------------------------------- fit

export interface MapFrame {
  /** Where ECharts draws the map (px in the canvas). */
  left: number;
  top: number;
  width: number;
  height: number;
  /** px per projected unit. */
  k: number;
  minX: number;
  minY: number;
  projection: Projection;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The projected bounds of these regions. */
export function projectedBounds(regions: readonly GeoRegion[], projection: Projection): Bounds {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of regions)
    for (const poly of r.polygons)
      for (const pt of poly[0] ?? []) {
        const [x, y] = projection.project(pt);
        if (x < b.minX) b.minX = x;
        if (y < b.minY) b.minY = y;
        if (x > b.maxX) b.maxX = x;
        if (y > b.maxY) b.maxY = y;
      }
  return b;
}

/** Height over width of the projected map. */
export function boundsAspect(b: Bounds): number {
  const w = b.maxX - b.minX;
  return w > 0 ? (b.maxY - b.minY) / w : 1;
}

/** The map fitted into `box`, centred, keeping its aspect. */
export function fitFrame(
  b: Bounds,
  projection: Projection,
  box: { left: number; top: number; width: number; height: number },
): MapFrame {
  const bw = Math.max(1e-9, b.maxX - b.minX);
  const bh = Math.max(1e-9, b.maxY - b.minY);
  const k = Math.max(0, Math.min(box.width / bw, box.height / bh));
  const width = bw * k;
  const height = bh * k;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
    k,
    minX: b.minX,
    minY: b.minY,
    projection,
  };
}

/** A place's px in the canvas. */
export function toPx(f: MapFrame, p: LonLat): XY {
  const [x, y] = f.projection.project(p);
  return [f.left + (x - f.minX) * f.k, f.top + (y - f.minY) * f.k];
}

/** The lon/lat under a px of the canvas (where a callout's label sits). */
export function toLonLat(f: MapFrame, px: readonly number[]): XY {
  const [x = 0, y = 0] = px;
  return f.projection.unproject([(x - f.left) / f.k + f.minX, (y - f.top) / f.k + f.minY]);
}

/** ECharts' geo layout for this frame (the same projection and box). */
export function geoLayout(f: MapFrame) {
  return {
    projection: { project: f.projection.project, unproject: f.projection.unproject },
    left: f.left,
    top: f.top,
    width: f.width,
    height: f.height,
    aspectScale: 1,
    roam: false,
  };
}

// ------------------------------------------------------------- measurement

export interface RegionShape {
  id: string;
  /** px² of everything the region draws. */
  area: number;
  /** px box of the region's biggest part (where a name could go). */
  box: { x: number; y: number; w: number; h: number };
  /** Inside the biggest part: where its name or callout dot goes (px). */
  anchor: XY;
  /** The biggest part's outline in px (a name must fit inside it). */
  ring: XY[];
}

function ringArea(pts: readonly XY[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const p = pts[i] as XY;
    const q = pts[j] as XY;
    a += (q[0] + p[0]) * (q[1] - p[1]);
  }
  return Math.abs(a / 2);
}

function boxOf(pts: readonly XY[]) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Where the line at `y` crosses a ring's edges, left to right. */
function crossings(pts: readonly XY[], y: number): number[] {
  const xs: number[] = [];
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x1, y1] = pts[i] as XY;
    const [x2, y2] = pts[j] as XY;
    if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  }
  return xs.sort((a, c) => a - c);
}

/** The widest stretch inside a ring along the line at `y`: [from, to], or null. */
function widestAt(pts: readonly XY[], y: number): [number, number] | null {
  const xs = crossings(pts, y);
  let best: [number, number] | null = null;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const seg: [number, number] = [xs[i] as number, xs[i + 1] as number];
    if (!best || seg[1] - seg[0] > best[1] - best[0]) best = seg;
  }
  return best;
}

/**
 * A point inside a ring where a name has the most room: the middle of the
 * widest stretch inside it, over seven lines across its middle (a centroid
 * can fall outside a crescent such as West Bengal), the central line
 * winning ties.
 */
export function innerPoint(pts: readonly XY[]): XY {
  const b = boxOf(pts);
  let best: XY = [b.x + b.w / 2, b.y + b.h / 2];
  let widest = -1;
  for (const k of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74]) {
    const y = b.y + b.h * k;
    const seg = widestAt(pts, y);
    if (seg && seg[1] - seg[0] > widest + 1) {
      widest = seg[1] - seg[0];
      best = [(seg[0] + seg[1]) / 2, y];
    }
  }
  return best;
}

/** Every region's px size and anchor in this frame. */
export function measureRegions(
  regions: readonly GeoRegion[],
  f: MapFrame,
): Map<string, RegionShape> {
  const out = new Map<string, RegionShape>();
  for (const r of regions) {
    let area = 0;
    let biggest: XY[] = [];
    let biggestArea = -1;
    for (const poly of r.polygons) {
      const outer = (poly[0] ?? []).map((p) => toPx(f, p));
      const a = ringArea(outer);
      area += a;
      if (a > biggestArea) {
        biggestArea = a;
        biggest = outer;
      }
    }
    out.set(r.id, {
      id: r.id,
      area,
      box: boxOf(biggest),
      anchor: innerPoint(biggest),
      ring: biggest,
    });
  }
  return out;
}

/** Whether a px point falls inside a px ring (ray casting). */
export function ringHas(ring: readonly XY[], [x, y]: readonly [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as XY;
    const [xj, yj] = ring[j] as XY;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a lon/lat falls inside a region (ray casting, holes counted). */
export function regionContains(r: GeoRegion, p: LonLat): boolean {
  let inside = false;
  for (const poly of r.polygons)
    for (const ring of poly) if (ringHas(ring as unknown as XY[], p)) inside = !inside;
  return inside;
}
