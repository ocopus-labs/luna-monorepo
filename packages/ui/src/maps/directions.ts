import type { LatLng } from './config';
import type { Fetcher } from './geocode';

/**
 * Mapbox Directions in the browser with the public token (maps-plan §5,
 * MAP-5: the tracker's route line), plus the bits of geometry a tracker needs
 * to decide when a route is still good.
 *
 * **Privacy (Mapbox is a sub-processor):** a request carries two coordinates
 * and fixed options, nothing else: no name, phone, address text, order or
 * account id. Callers pass points they are already allowed to show (the
 * tracker's rider point and delivery area are rounded to ~110 m by the API).
 *
 * **Cost:** one request is one billed Directions request. Callers decide when
 * to ask (the tracker's `routeDecision`); this client never retries.
 */

const DIRECTIONS = 'https://api.mapbox.com/directions/v5/mapbox';

/** Car routing with live traffic: the nearest Mapbox has to a two-wheeler in a city. */
export const ROUTE_PROFILE = 'driving-traffic';

export interface Route {
  /** The line to draw, start to end. */
  path: LatLng[];
  /** Road distance, metres. */
  distanceM: number;
  /** Mapbox's travel time, seconds. */
  durationS: number;
}

const coord = (p: LatLng) => `${Math.round(p.lng * 1e5) / 1e5},${Math.round(p.lat * 1e5) / 1e5}`;

/** The one Directions URL we send: two points, a simplified GeoJSON line, no steps. */
export function directionsUrl(token: string, from: LatLng, to: LatLng): string {
  const params = new URLSearchParams({
    access_token: token,
    geometries: 'geojson',
    overview: 'simplified',
    alternatives: 'false',
    steps: 'false',
  });
  return `${DIRECTIONS}/${ROUTE_PROFILE}/${coord(from)};${coord(to)}?${params}`;
}

/** Mapbox's answer, as far as we read it. */
interface DirectionsBody {
  code?: string;
  routes?: Array<{
    distance?: number;
    duration?: number;
    geometry?: { type?: string; coordinates?: unknown };
  }>;
}

const isCoord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A GeoJSON `[lng, lat]` pair as a point, or null. */
function pointOf(c: unknown): LatLng | null {
  if (!Array.isArray(c)) return null;
  const [lng, lat] = c as unknown[];
  return isCoord(lat) && isCoord(lng) ? { lat, lng } : null;
}

/** A metres/seconds figure Mapbox sent, or null. */
function amountOf(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** A route's distance and time, when both are real figures. */
function sizeOf(r: { distance?: unknown; duration?: unknown }): { distanceM: number; durationS: number } | null {
  const distanceM = amountOf(r.distance);
  const durationS = amountOf(r.duration);
  return distanceM === null || durationS === null ? null : { distanceM, durationS };
}

/** The first route of an `Ok` answer, if any. */
function firstRoute(body: unknown): NonNullable<DirectionsBody['routes']>[number] | null {
  const b = (body ?? {}) as DirectionsBody;
  return (b.code === 'Ok' && b.routes?.[0]) || null;
}

/** The drawable points of a GeoJSON line. */
function lineOf(coords: unknown): LatLng[] {
  if (!Array.isArray(coords)) return [];
  return coords.map(pointOf).filter((p): p is LatLng => p !== null);
}

/** A route from Mapbox's answer, or null when it has none we can draw. */
export function parseRoute(body: unknown): Route | null {
  const r = firstRoute(body);
  if (!r) return null;
  const path = lineOf(r.geometry?.coordinates);
  const size = sizeOf(r);
  return path.length >= 2 && size ? { path, ...size } : null;
}

/** One route between two points, or null (no token, no road, offline, an error). */
export async function fetchRoute(
  token: string,
  from: LatLng,
  to: LatLng,
  { fetcher = globalThis.fetch, signal }: { fetcher?: Fetcher; signal?: AbortSignal } = {},
): Promise<Route | null> {
  try {
    const res = await fetcher(directionsUrl(token, from, to), { signal });
    if (!res.ok) return null;
    return parseRoute(await res.json());
  } catch {
    return null;
  }
}

// ── Geometry (short distances; a city-sized flat approximation) ──

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle metres between two points. */
export function metresBetween(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Metres east/north of `origin` (equirectangular; fine within a city). */
function local(origin: LatLng, p: LatLng): [number, number] {
  return [rad(p.lng - origin.lng) * R * Math.cos(rad(origin.lat)), rad(p.lat - origin.lat) * R];
}

interface Nearest {
  /** Metres from the point to the line. */
  off: number;
  /** Metres along the line from its start to the nearest spot. */
  along: number;
  /** The segment the nearest spot is on (its first corner's index). */
  index: number;
}

/** `p` against one segment a→b: how far off, and how far along it (metres). */
function onSegment(a: LatLng, b: LatLng, p: LatLng): { off: number; along: number; length: number } {
  const [bx, by] = local(a, b);
  const [px, py] = local(a, p);
  const len2 = bx * bx + by * by;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
  const length = Math.sqrt(len2);
  return { off: Math.hypot(px - t * bx, py - t * by), along: t * length, length };
}

/** The nearest spot on a path to `p`: how far off it is and how far along. */
export function nearestOnPath(p: LatLng, path: readonly LatLng[]): Nearest {
  if (path.length === 0) return { off: Number.POSITIVE_INFINITY, along: 0, index: 0 };
  if (path.length === 1) return { off: metresBetween(p, path[0]!), along: 0, index: 0 };
  let best: Nearest = { off: Number.POSITIVE_INFINITY, along: 0, index: 0 };
  let walked = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const s = onSegment(path[i]!, path[i + 1]!, p);
    if (s.off < best.off) best = { off: s.off, along: walked + s.along, index: i };
    walked += s.length;
  }
  return best;
}

/** The path's own length, metres (the same flat measure as `nearestOnPath`). */
export function pathLength(path: readonly LatLng[]): number {
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) total += onSegment(path[i]!, path[i + 1]!, path[i]!).length;
  return total;
}

/**
 * What is left of a path from the spot nearest `p`: `p` itself, then the
 * path's later corners. The tracker draws this, so the line starts at the
 * rider and the part already ridden is gone.
 */
export function pathFrom(p: LatLng, path: readonly LatLng[]): LatLng[] {
  if (path.length < 2) return [p, ...path];
  return [p, ...path.slice(nearestOnPath(p, path).index + 1)];
}
