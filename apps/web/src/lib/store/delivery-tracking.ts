import { formatKm, type TrackedOrder } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { metresBetween, nearestOnPath, pathLength, type LatLng, type Route } from '@ocopus/ui/maps';

/**
 * The delivery tracker's live part (maps-plan §5, MAP-5): which phase the
 * delivery is in, when the route line may be asked for again, the ETA and
 * the words that are both the map's summary and what a screen reader hears.
 *
 * **Rider location is a staff member's personal data.** The tracker only
 * ever has what the API hands a guest (`guestRiderPosition`): a point
 * rounded to ~110 m, only while the delivery is on the way and the point is
 * under 2 minutes old, none within ~150 m of the drop pin, nothing once it
 * ended. This module draws from that and never keeps a trail: the route
 * cache holds one Mapbox line (its start is the rider's rounded point when
 * it was fetched), in this tab's session storage only, deleted when the
 * delivery is no longer on its way.
 *
 * **Cost guard (Directions):** a route is fetched only while the rider is on
 * the way with a shared point and the tab is visible; then again only when
 * the rider is more than {@link ROUTE_OFF_M} off the line, and never sooner
 * than {@link ROUTE_MIN_GAP_MS} after the last try (a failure waits too).
 * The ETA between fetches comes from how far along the line the rider is.
 */

export type TrackingPhase = 'preparing' | 'on_the_way' | 'arriving' | 'ended';

export interface TrackingView {
  orderId: string;
  phase: TrackingPhase;
  /** The rider's shared point (rounded by the API), only while on the way. */
  rider: LatLng | null;
  /** The drop area (rounded by the API). */
  area: LatLng | null;
}

const ENDED_DELIVERY = new Set(['delivered', 'failed', 'cancelled']);

/** The delivery (or the whole order) is over. */
function deliveryEnded(order: TrackedOrder): boolean {
  return order.isTerminal || ENDED_DELIVERY.has(order.deliveryStatus ?? '');
}

function phaseOf(order: TrackedOrder): TrackingPhase {
  if (deliveryEnded(order)) return 'ended';
  if (order.deliveryStatus !== 'in_transit') return 'preparing';
  return order.riderArriving ? 'arriving' : 'on_the_way';
}

/** The tracker's view of a delivery order; null for any other order. */
export function trackingView(order: TrackedOrder): TrackingView | null {
  if (order.orderType !== 'delivery') return null;
  const phase = phaseOf(order);
  const at = phase === 'on_the_way' ? order.riderLocation : null;
  const rider = at ? { lat: at.lat, lng: at.lng } : null;
  return { orderId: order.id, phase, rider, area: order.deliveryArea };
}

// ── The route: when to ask Mapbox ──

/** A rider further than this off the line gets a new route (metres). */
export const ROUTE_OFF_M = 150;
/** At most one Directions request per order this often (ms), failures included. */
export const ROUTE_MIN_GAP_MS = 150_000;
/** A cached route older than this isn't reused (a long-open tab). */
export const ROUTE_CACHE_MAX_AGE_MS = 30 * 60_000;

export interface CachedRoute {
  orderId: string;
  route: Route;
  /** When it was fetched (ms). */
  at: number;
}

export type RouteDecision = 'fetch' | 'keep' | 'drop';

/**
 * What to do with the route now: `drop` once the delivery isn't on its way
 * (before pick-up, or ended); `fetch` when on the way with a point and
 * either no route yet or the rider well off it, and the last try is old
 * enough; else `keep`.
 */
export function routeDecision(
  view: TrackingView,
  cached: CachedRoute | null,
  lastTryAt: number | null,
  now: number,
): RouteDecision {
  if (view.phase === 'preparing' || view.phase === 'ended') return 'drop';
  const rider = routable(view);
  if (!rider || triedRecently(lastTryAt, now)) return 'keep';
  if (!cached) return 'fetch';
  return nearestOnPath(rider, cached.route.path).off > ROUTE_OFF_M ? 'fetch' : 'keep';
}

/** The rider's point when a route to the area can be drawn from it. */
function routable(view: TrackingView): LatLng | null {
  if (view.phase !== 'on_the_way' || !view.area) return null;
  return view.rider;
}

function triedRecently(lastTryAt: number | null, now: number): boolean {
  return lastTryAt !== null && now - lastTryAt < ROUTE_MIN_GAP_MS;
}

// ── The route cache: this tab's session storage, one entry per order ──

const KEY = 'ocopus:track-route:';

type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isPoint(v: unknown): v is LatLng {
  const p = v as LatLng | null;
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
}

const isLine = (path: unknown): path is LatLng[] => Array.isArray(path) && path.length >= 2 && path.every(isPoint);

function isRoute(r: Route | undefined): r is Route {
  if (!r || !isLine(r.path)) return false;
  return Number.isFinite(r.distanceM) && Number.isFinite(r.durationS);
}

function isFresh(c: CachedRoute | null, orderId: string, now: number): c is CachedRoute {
  if (c?.orderId !== orderId || !Number.isFinite(c.at)) return false;
  return now - c.at < ROUTE_CACHE_MAX_AGE_MS && isRoute(c.route);
}

export function readCachedRoute(store: SessionStore | null, orderId: string, now: number): CachedRoute | null {
  try {
    const raw = store?.getItem(KEY + orderId);
    const c = raw ? (JSON.parse(raw) as CachedRoute | null) : null;
    return isFresh(c, orderId, now) ? c : null;
  } catch {
    return null;
  }
}

export function saveCachedRoute(store: SessionStore | null, entry: CachedRoute): void {
  try {
    store?.setItem(KEY + entry.orderId, JSON.stringify(entry));
  } catch {
    // Storage full or blocked: the route lives in memory for this page only.
  }
}

type SweepStore = SessionStore & Pick<Storage, 'key' | 'length'>;

/**
 * Remove every cached route but `keep`'s: one this tab kept from a tracker
 * left mid-trip, or an expired one. Run when a tracker opens.
 */
export function sweepCachedRoutes(store: SweepStore | null, keep: string | null, now: number): void {
  try {
    const stale = routeKeys(store).filter((k) => k.slice(KEY.length) !== keep || !readCachedRoute(store, keep, now));
    for (const k of stale) store?.removeItem(k);
  } catch {
    // Blocked storage held nothing.
  }
}

/** Every route key in the store. */
function routeKeys(store: SweepStore | null): string[] {
  const keys: string[] = [];
  for (let i = 0; i < (store?.length ?? 0); i++) keys.push(store?.key(i) ?? '');
  return keys.filter((k) => k.startsWith(KEY));
}

export function forgetCachedRoute(store: SessionStore | null, orderId: string): void {
  try {
    store?.removeItem(KEY + orderId);
  } catch {
    // Blocked storage held nothing.
  }
}

// ── ETA and the summary ──

export interface TrackingEta {
  /** Whole minutes left (at least 1), or null without a route. */
  minutes: number | null;
  /** Kilometres left: along the route, else in a straight line. */
  km: number;
}

/**
 * How far and how long: along the route when there is one (Mapbox's time
 * scaled by the share of the line still ahead), else the straight line to
 * the drop area and no minutes.
 */
export function trackingEta(view: TrackingView, route: Route | null): TrackingEta | null {
  if (view.phase !== 'on_the_way' || !view.rider) return null;
  if (route && route.path.length >= 2) return etaAlong(view.rider, route);
  return view.area ? { minutes: null, km: metresBetween(view.rider, view.area) / 1000 } : null;
}

/** Mapbox's time scaled by the share of the line still ahead of the rider. */
function etaAlong(rider: LatLng, route: Route): TrackingEta {
  const length = pathLength(route.path);
  const near = nearestOnPath(rider, route.path);
  const left = Math.max(0, length - near.along);
  const share = length > 0 ? left / length : 0;
  return { minutes: Math.max(1, Math.round((route.durationS * share) / 60)), km: (left + near.off) / 1000 };
}

/**
 * The tracker's one line about the rider ("Arriving in about 8 minutes ·
 * rider 1.2 km away"): the chip on the map, the map's text equivalent and
 * what the live region says. Null when there is nothing live to say.
 */
export function trackingSummary(view: TrackingView | null, eta: TrackingEta | null): string | null {
  if (view?.phase === 'arriving') return m.store_track_rider_arriving();
  if (view?.phase !== 'on_the_way' || !eta) return null;
  const distance = formatKm(eta.km);
  if (eta.minutes === null) return m.store_track_rider_distance({ distance });
  return m.store_track_eta_live({ minutes: eta.minutes, distance });
}

// ── The live region: polite, and not every ping ──

/** A new sentence in the same phase is announced at most this often. */
export const ANNOUNCE_GAP_MS = 60_000;

export interface Announced {
  text: string;
  phase: TrackingPhase;
  at: number;
}

/**
 * What the live region should hold now. A new phase (on the way → arriving)
 * is said at once; a new ETA in the same phase only after
 * {@link ANNOUNCE_GAP_MS}; the same words are never repeated.
 */
export function nextAnnouncement(
  prev: Announced | null,
  text: string | null,
  phase: TrackingPhase,
  now: number,
): Announced | null {
  const samePhase = prev?.phase === phase;
  if (!text) return samePhase ? prev : null;
  if (samePhase && !worthSaying(prev, text, now)) return prev;
  return { text, phase, at: now };
}

/** A new sentence in the same phase, and the last one is old enough. */
function worthSaying(prev: Announced | null, text: string, now: number): boolean {
  return !prev || (prev.text !== text && now - prev.at >= ANNOUNCE_GAP_MS);
}
