/**
 * MAP-3 (maps-plan §5): how a business's (or an outlet's) map pin was set,
 * and the checks the re-geocode report runs over stored pins.
 *
 * The pin itself stays in `businesses.address.coordinates`; how it was set
 * is `businesses.location_source` and, for a GPS fix, `location_accuracy_m`.
 * A Mapbox place id is deliberately **not** stored: Mapbox's Search Box and
 * temporary geocoding results are for temporary use only, so we keep only
 * what the person confirmed on the map and can edit (the pin and the
 * address parts they reviewed). See the MAP-3 PR for the terms.
 */

/** How a person set the pin: picked in search, their device's GPS, moved the map, or typed only. */
export const LOCATION_SOURCES = ['search', 'gps', 'pin', 'typed'] as const;
export type LocationSource = (typeof LOCATION_SOURCES)[number];

/**
 * What the column may hold: a person's source, or `geocoded` when the
 * re-geocode script (`apps/api/scripts/regeocode-businesses.ts --apply`)
 * set the pin from the typed address with Mapbox permanent geocoding. A
 * client may echo `geocoded` back unchanged (a save that didn't move the
 * pin); it is metadata, never trusted for anything.
 */
export const STORED_LOCATION_SOURCES = [...LOCATION_SOURCES, 'geocoded'] as const;
export type StoredLocationSource = (typeof STORED_LOCATION_SOURCES)[number];

/** A GPS accuracy above this (100 km) is not a fix worth keeping. */
export const LOCATION_ACCURACY_MAX_M = 100_000;

export function isLocationSource(v: unknown): v is LocationSource {
  return typeof v === 'string' && (LOCATION_SOURCES as readonly string[]).includes(v);
}

export function isStoredLocationSource(v: unknown): v is StoredLocationSource {
  return typeof v === 'string' && (STORED_LOCATION_SOURCES as readonly string[]).includes(v);
}

/**
 * The accuracy worth storing: only for a GPS fix, a whole number of metres
 * in range; anything else is null.
 */
export function storedAccuracyM(
  source: string | null | undefined,
  accuracyM: unknown,
): number | null {
  if (source !== 'gps') return null;
  return inAccuracyRange(accuracyM) ? Math.round(accuracyM) : null;
}

function inAccuracyRange(v: unknown): v is number {
  return typeof v === 'number' && v >= 0 && v <= LOCATION_ACCURACY_MAX_M;
}

// ── Re-geocode report checks ─────────────────────────────────────────────

interface Point {
  readonly lat: number;
  readonly lng: number;
}

/** [south, north, west, east] in degrees. */
type Box = readonly [number, number, number, number];

/** India, generously (Indira Point to the north of Ladakh, Gujarat's west to Arunachal's east). */
export const INDIA_BOX: Box = [6.4, 37.2, 68.0, 97.5];

/**
 * Points that mean "nobody set this": the old pickers' start
 * (`{22.5, 79}`) and the common "India" centroids geocoders return for an
 * address they couldn't place. A pin within `DEFAULT_POINT_RADIUS_KM` of
 * one is a default, not a business.
 */
export const DEFAULT_POINTS: readonly (Point & { readonly name: string })[] = [
  { name: 'Luna picker start', lat: 22.5, lng: 79 },
  { name: 'India centroid (Google)', lat: 20.5937, lng: 78.9629 },
  { name: 'India centroid (OSM)', lat: 22.3511148, lng: 78.6677428 },
  { name: 'India centroid (Mapbox)', lat: 22.0, lng: 79.0 },
  { name: 'India centroid', lat: 23.0, lng: 80.0 },
  { name: 'India centroid', lat: 21.0, lng: 78.0 },
];
export const DEFAULT_POINT_RADIUS_KM = 3;

/** Rough boxes per state/UT (generous: the check is for "clearly wrong", not borders). */
const STATE_BOXES: Readonly<Record<string, Box>> = {
  delhi: [28.4, 28.89, 76.83, 77.35],
  haryana: [27.65, 30.93, 74.45, 77.6],
  punjab: [29.53, 32.51, 73.87, 76.94],
  chandigarh: [30.66, 30.8, 76.68, 76.85],
  himachal: [30.38, 33.22, 75.58, 79.0],
  // India's position: J&K and Ladakh with Gilgit-Baltistan and Aksai Chin.
  jk_ladakh: [32.2, 37.1, 72.5, 80.4],
  up: [23.87, 30.42, 77.08, 84.64],
  uttarakhand: [28.71, 31.46, 77.57, 81.04],
  rajasthan: [23.06, 30.2, 69.48, 78.27],
  gujarat: [20.12, 24.71, 68.16, 74.48],
  dnh_dd: [20.0, 20.8, 70.8, 73.3],
  maharashtra: [15.6, 22.03, 72.64, 80.9],
  goa: [14.89, 15.8, 73.68, 74.34],
  mp: [21.07, 26.87, 74.03, 82.82],
  chhattisgarh: [17.78, 24.1, 80.24, 84.4],
  telangana: [15.83, 19.92, 77.23, 81.33],
  ap: [12.62, 19.92, 76.76, 84.77],
  karnataka: [11.59, 18.45, 74.05, 78.59],
  tamil_nadu: [8.07, 13.56, 76.23, 80.35],
  puducherry: [10.8, 12.1, 75.5, 79.9],
  kerala: [8.18, 12.79, 74.86, 77.42],
  lakshadweep: [8.0, 12.5, 71.6, 74.0],
  west_bengal: [21.5, 27.22, 85.82, 89.88],
  sikkim: [27.08, 28.13, 88.0, 88.92],
  andaman: [6.5, 14.0, 92.0, 94.0],
  odisha: [17.78, 22.57, 81.37, 87.53],
  assam: [24.13, 28.0, 89.69, 96.02],
  arunachal: [26.65, 29.47, 91.55, 97.42],
  meghalaya: [25.0, 26.12, 89.82, 92.81],
  manipur: [23.83, 25.68, 93.0, 94.78],
  mizoram: [21.94, 24.53, 92.25, 93.44],
  nagaland: [25.2, 27.04, 93.33, 95.25],
  tripura: [22.94, 24.53, 91.15, 92.34],
  bihar: [24.28, 27.52, 83.32, 88.3],
  jharkhand: [21.96, 25.35, 83.32, 87.97],
};

/**
 * India Post's postal circles by the PIN's first two digits (the zone and
 * sub-zone). 90–99 is the Army Postal Service: no fixed place, not checked.
 */
const PIN_REGIONS: Readonly<Record<string, readonly string[]>> = (() => {
  const out: Record<string, readonly string[]> = {};
  const set = (from: number, to: number, regions: readonly string[]) => {
    for (let p = from; p <= to; p++) out[String(p)] = regions;
  };
  set(11, 11, ['delhi']);
  set(12, 13, ['haryana', 'delhi']);
  set(14, 15, ['punjab']);
  set(16, 16, ['punjab', 'chandigarh', 'haryana']);
  set(17, 17, ['himachal']);
  set(18, 19, ['jk_ladakh']);
  set(20, 28, ['up', 'uttarakhand']);
  set(30, 34, ['rajasthan']);
  set(36, 39, ['gujarat', 'dnh_dd']);
  set(40, 44, ['maharashtra', 'goa']);
  set(45, 48, ['mp']);
  set(49, 49, ['chhattisgarh']);
  set(50, 50, ['telangana']);
  set(51, 53, ['ap', 'telangana', 'puducherry']);
  set(56, 59, ['karnataka']);
  set(60, 64, ['tamil_nadu', 'puducherry']);
  set(67, 69, ['kerala', 'lakshadweep', 'puducherry']);
  set(70, 74, ['west_bengal', 'sikkim', 'andaman']);
  set(75, 77, ['odisha']);
  set(78, 78, ['assam']);
  set(79, 79, ['arunachal', 'meghalaya', 'manipur', 'mizoram', 'nagaland', 'tripura', 'assam']);
  set(80, 85, ['bihar', 'jharkhand']);
  return out;
})();

/** About 25 km of slack around a state's box. */
const BOX_MARGIN_DEG = 0.25;

function inBox(p: Point, [s, n, w, e]: Box, margin = 0): boolean {
  return p.lat >= s - margin && p.lat <= n + margin && p.lng >= w - margin && p.lng <= e + margin;
}

function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Decimal places a coordinate was written with (`18.52` → 2). */
function decimals(n: number): number {
  const s = String(n);
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

/**
 * Why a stored pin needs a look, worst first:
 * - `missing`: no pin (or `0, 0`, which `businessCoordinates` already ignores);
 * - `default`: on a picker start or an "India" centroid;
 * - `outside_india`: an Indian address with a pin outside India;
 * - `pincode_mismatch`: outside the states its PIN's postal circle covers;
 * - `coarse`: written to two decimals or fewer (a city, not a building);
 * - `ok`.
 */
export type PinVerdict =
  'missing' | 'default' | 'outside_india' | 'pincode_mismatch' | 'coarse' | 'ok';

export interface PinCheckInput {
  readonly point: Point | null;
  readonly country: string | null | undefined;
  readonly pincode: string | null | undefined;
}

export function checkBusinessPin({ point, country, pincode }: PinCheckInput): PinVerdict {
  if (!hasPoint(point)) return 'missing';
  if (isDefaultPoint(point)) return 'default';
  return indianVerdict(point, country, pincode) ?? (isCoarse(point) ? 'coarse' : 'ok');
}

/** The India-only checks; null when they pass or don't apply. */
function indianVerdict(
  point: Point,
  country: string | null | undefined,
  pincode: string | null | undefined,
): PinVerdict | null {
  if ((country || 'IN').toUpperCase() !== 'IN') return null;
  if (!inBox(point, INDIA_BOX)) return 'outside_india';
  return matchesPincode(point, pincode) ? null : 'pincode_mismatch';
}

function isDefaultPoint(point: Point): boolean {
  return DEFAULT_POINTS.some((d) => distanceKm(d, point) <= DEFAULT_POINT_RADIUS_KM);
}

/** A usable pin: both coordinates finite, and not `0, 0`. */
function hasPoint(point: Point | null): point is Point {
  if (!point) return false;
  const finite = [point.lat, point.lng].every(Number.isFinite);
  return finite && (point.lat !== 0 || point.lng !== 0);
}

/** Inside one of the PIN's postal circle states (true when the PIN can't be checked). */
function matchesPincode(point: Point, pincode: string | null | undefined): boolean {
  const regions = pincodeRegions(pincode);
  return !regions || regions.some((r) => inBox(point, STATE_BOXES[r]!, BOX_MARGIN_DEG));
}

/** Both coordinates written to two decimals or fewer: a city, not a building. */
function isCoarse(point: Point): boolean {
  return decimals(point.lat) <= 2 && decimals(point.lng) <= 2;
}

/** The regions a PIN's postal circle covers, or null when it can't be checked. */
export function pincodeRegions(pincode: string | null | undefined): readonly string[] | null {
  const pin = (pincode ?? '').trim();
  if (!/^[1-9][0-9]{5}$/.test(pin)) return null;
  return PIN_REGIONS[pin.slice(0, 2)] ?? null;
}

/**
 * How a business row's pin was set, read off the API's business payload
 * (`locationSource` / `locationAccuracyM`); unknown values read as null.
 */
export function businessPinMeta(row: unknown): {
  source: StoredLocationSource | null;
  accuracyM: number | null;
} {
  const r = (row ?? {}) as {
    locationSource?: unknown;
    locationAccuracyM?: unknown;
  };
  const source = isStoredLocationSource(r.locationSource) ? r.locationSource : null;
  return { source, accuracyM: storedAccuracyM(source, r.locationAccuracyM) };
}
