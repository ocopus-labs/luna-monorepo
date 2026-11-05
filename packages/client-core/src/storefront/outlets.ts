
/**
 * "Outlets near you" for a brand's guest pages (MAP-4, maps-plan §5): the
 * brand's public outlets (`GET public/business/:slug/outlets`), and the
 * order to list them in. Distances are worked out on the device from a
 * point the guest already gave (their delivery spot, or "Near me"): the
 * guest's position is never sent anywhere for this.
 */

export interface LatLngPoint {
  readonly lat: number;
  readonly lng: number;
}

export interface GuestOutlet {
  readonly slug: string;
  readonly name: string;
  /** Its city, when its owner shows the address. */
  readonly city: string | null;
  /** Its pin, when its owner shows the map. */
  readonly pin: LatLngPoint | null;
  /** The outlet whose page this is. */
  readonly current: boolean;
}

export interface GuestOutlets {
  readonly brand: { readonly name: string } | null;
  readonly outlets: readonly GuestOutlet[];
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A finite number within ±`max`, else null. */
const coord = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null;

function point(v: unknown): LatLngPoint | null {
  const p = obj(v);
  const lat = coord(p.lat, 90);
  const lng = coord(p.lng, 180);
  return lat === null || lng === null ? null : { lat, lng };
}

function outlet(v: unknown): GuestOutlet | null {
  const o = obj(v);
  const slug = text(o.slug);
  const name = text(o.name);
  if (!slug || !name) return null;
  return { slug, name, city: text(o.city), pin: point(o.pin), current: o.current === true };
}

export function parseGuestOutlets(raw: unknown): GuestOutlets {
  const r = obj(raw);
  const name = text(obj(r.brand).name);
  const list = Array.isArray(r.outlets) ? r.outlets : [];
  return {
    brand: name ? { name } : null,
    outlets: list.map(outlet).filter((o): o is GuestOutlet => o !== null),
  };
}

const EARTH_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km (straight line, not the road). */
export function distanceKm(a: LatLngPoint, b: LatLngPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface RankedGuestOutlet extends GuestOutlet {
  /** Straight-line km from `from`; null without a point or a pin. */
  readonly km: number | null;
}

/**
 * The other outlets (never the current one), nearest first when `from` is
 * known; outlets without a pin after those with one, then by name.
 */
export function rankOutlets(outlets: readonly GuestOutlet[], from: LatLngPoint | null): RankedGuestOutlet[] {
  return outlets
    .filter((o) => !o.current)
    .map((o) => ({ ...o, km: from && o.pin ? distanceKm(from, o.pin) : null }))
    .sort((a, b) => kmOrder(a.km, b.km) || a.name.localeCompare(b.name));
}

/** Nearer first; no distance after any distance. */
function kmOrder(a: number | null, b: number | null): number {
  const far = Number.POSITIVE_INFINITY;
  return (a ?? far) - (b ?? far) || 0;
}

/** "850 m", "2.4 km", "38 km" (straight line). */
export function formatKm(km: number): string {
  if (km < 1) return `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m`;
  if (km < 10) return `${km.toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`;
  return `${Math.round(km).toLocaleString('en-IN')} km`;
}
