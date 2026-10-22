/**
 * Delivery (PRD 07): the status transition table, driver vehicles, limits,
 * socket event, and the one geometry module for delivery zones.
 *
 * Axis order is pinned here (DLV-FR-16, CUS-15): a zone vertex and a pin are
 * **`[lat, lng]`**. Map libraries and GeoJSON use `[lng, lat]`; the converters
 * below are the only code that reorders coordinates. The API and the web both
 * use these functions, so the zone a manager draws contains exactly the
 * points the server matches (G3).
 */

import type { DeliveryStatus } from './statuses';

// ── Status flow ────────────────────────────────────────────────────────

/** Allowed moves of `Delivery.status` (`cancelled` is server-only). */
export const DELIVERY_TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = {
  pending: ['assigned'],
  assigned: ['picked_up', 'failed'],
  picked_up: ['in_transit', 'failed'],
  in_transit: ['delivered', 'failed'],
  delivered: [],
  failed: [],
  cancelled: [],
};

/** Statuses after which a delivery is over (driver freed, link expiry clock starts). */
export const TERMINAL_DELIVERY_STATUSES = ['delivered', 'failed', 'cancelled'] as const satisfies readonly DeliveryStatus[];

/** Non-terminal statuses, in board order. */
export const ACTIVE_DELIVERY_STATUSES = ['pending', 'assigned', 'picked_up', 'in_transit'] as const satisfies readonly DeliveryStatus[];

/** Statuses a driver can be moved off (reassign, Q60). */
export const REASSIGNABLE_DELIVERY_STATUSES = ['assigned', 'picked_up'] as const satisfies readonly DeliveryStatus[];

export function isTerminalDeliveryStatus(status: string): boolean {
  return (TERMINAL_DELIVERY_STATUSES as readonly string[]).includes(status);
}

export function canMoveDelivery(from: string, to: string): boolean {
  const next = DELIVERY_TRANSITIONS[from as DeliveryStatus];
  return !!next && (next as readonly string[]).includes(to);
}

/**
 * Customer tracking links answer this many days after the delivery ends
 * (Q62), the same window as the order tracker that links to them (BE-PUB-08;
 * the brief's 7 days was aligned to 30 on dev before CX5).
 */
export const DELIVERY_TRACKING_TTL_DAYS = 30;

/** A rider link keeps working this long after the delivery ends (plan §4.9). */
export const RIDER_LINK_GRACE_MINUTES = 120;

/** A rider link never outlives this, even on a delivery that never ends. */
export const RIDER_LINK_MAX_HOURS = 24;

/** A rider's shared location is shown only while this fresh (plan §12.2). */
export const RIDER_LOCATION_FRESH_MS = 2 * 60_000;

/** The board's fallback poll while the socket isn't live (DLV-FR-08, G5). */
export const DELIVERY_POLL_MS = 15_000;

/** How far back the board's "Done" column reaches. */
export const DELIVERY_RECENT_HOURS = 12;

export const DELIVERY_LIMITS = {
  zoneVerticesMin: 3,
  zoneVerticesMax: 200,
  /** Money as decimal strings, ≤ 2 dp, ≤ 99,999,999.99 (`Decimal(10, 2)`). */
  moneyPattern: /^\d{1,8}(\.\d{1,2})?$/,
  estimatedMinutesMax: 600,
  nameMax: 80,
  reasonMax: 200,
} as const;

// ── Drivers ────────────────────────────────────────────────────────────

export const VEHICLE_TYPES = ['motorcycle', 'scooter', 'bicycle', 'car', 'van'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_LABELS: Readonly<Record<VehicleType, string>> = {
  motorcycle: 'Motorcycle',
  scooter: 'Scooter',
  bicycle: 'Bicycle',
  car: 'Car',
  van: 'Van',
};

/** A stored vehicle as a label; unknown legacy values show as stored. */
export function vehicleLabel(value: string | null | undefined): string {
  if (!value) return '';
  return VEHICLE_LABELS[value as VehicleType] ?? value;
}

/**
 * A driver's phone as E.164. Local Indian input (`98765 43210`, `098765…`,
 * `+91 98765-43210`) becomes `+919876543210`; an already international number
 * keeps its country code. Returns null when it isn't a plausible number.
 */
export function normalizeDriverPhone(input: string, defaultCountryCode = '91'): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  if (hasPlus) {
    // International: + then 8–15 digits, no leading 0.
    if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  } else {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('0')) digits = digits.slice(1);
    if (defaultCountryCode === '91') {
      if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
      if (!/^[6-9]\d{9}$/.test(digits)) return null;
    }
    digits = `${defaultCountryCode}${digits}`;
  }
  if (digits.startsWith('91') && !/^91[6-9]\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

// ── Realtime ───────────────────────────────────────────────────────────

/** Delivery events on the `/orders` business room (BE-DLV-02). */
export const DELIVERY_UPDATED_SOCKET_EVENT = 'delivery:updated';

export type DeliveryUpdateReason = 'created' | 'assigned' | 'reassigned' | 'status' | 'cancelled' | 'rider_link' | 'location';

/** Payload of `delivery:updated`; no PII, the board refetches on it. */
export interface DeliveryUpdatedPayload {
  deliveryId: string | null;
  orderId: string;
  status: DeliveryStatus | null;
  reason: DeliveryUpdateReason;
}

// ── Geometry ───────────────────────────────────────────────────────────

/** A point as stored and sent by the API: `[lat, lng]` (DLV-FR-16). */
export type LatLng = readonly [lat: number, lng: number];
/** A zone outline: ordered `[lat, lng]` vertices, implicitly closed. */
export type LatLngRing = readonly LatLng[];

/** For Leaflet (`L.latLng`, `L.polygon`): `{lat, lng}`. */
export function toLeafletLatLng(p: LatLng): { lat: number; lng: number } {
  return { lat: p[0], lng: p[1] };
}

export function fromLeafletLatLng(p: { lat: number; lng: number }): LatLng {
  return [p.lat, p.lng];
}

/** GeoJSON ring: `[lng, lat]` positions, closed (first = last). */
export function toGeoJsonRing(ring: LatLngRing): [number, number][] {
  const out = ring.map((p) => [p[1], p[0]] as [number, number]);
  if (out.length > 0) out.push([out[0][0], out[0][1]]);
  return out;
}

export function fromGeoJsonRing(positions: readonly (readonly number[])[]): LatLng[] {
  const ring = positions.map((p) => [p[1], p[0]] as LatLng);
  if (ring.length > 1) {
    const a = ring[0];
    const b = ring[ring.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) ring.pop();
  }
  return ring;
}

function isLatLng(p: unknown): p is LatLng {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    p[0] >= -90 &&
    p[0] <= 90 &&
    p[1] >= -180 &&
    p[1] <= 180
  );
}

/** A stored polygon as a ring, or null when it isn't a list of `[lat, lng]`. */
export function parseRing(value: unknown): LatLng[] | null {
  if (!Array.isArray(value) || !value.every(isLatLng)) return null;
  return value.map((p) => [p[0], p[1]] as LatLng);
}

/**
 * Round to 6 dp (~0.1 m), drop consecutive duplicates (and a closing vertex
 * equal to the first). Edge case §9.6: duplicate vertices collapse.
 */
export function normalizeRing(ring: LatLngRing): LatLng[] {
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const out: LatLng[] = [];
  for (const p of ring) {
    const q: LatLng = [r6(p[0]), r6(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
  }
  while (out.length > 1) {
    const a = out[0];
    const b = out[out.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) out.pop();
    else break;
  }
  return out;
}

/**
 * Ray casting with y = latitude, x = longitude: a horizontal ray from the
 * point counts edge crossings; odd means inside. Points exactly on an edge
 * may land either way.
 */
export function pointInRing(point: LatLng, ring: LatLngRing): boolean {
  if (ring.length < 3) return false;
  const [y, x] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i];
    const [yj, xj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function orient(a: LatLng, b: LatLng, c: LatLng): number {
  // Cross product in (x = lng, y = lat).
  const v = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
  return Math.abs(v) < 1e-12 ? 0 : v > 0 ? 1 : -1;
}

function onSegment(a: LatLng, b: LatLng, p: LatLng): boolean {
  return (
    Math.min(a[0], b[0]) <= p[0] &&
    p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] &&
    p[1] <= Math.max(a[1], b[1])
  );
}

/** Whether segments ab and cd intersect (touching counts). */
function segmentsIntersect(a: LatLng, b: LatLng, c: LatLng, d: LatLng): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a, b, c)) return true;
  if (o2 === 0 && onSegment(a, b, d)) return true;
  if (o3 === 0 && onSegment(c, d, a)) return true;
  if (o4 === 0 && onSegment(c, d, b)) return true;
  return false;
}

/** Whether segments cross at an interior point of both (shared endpoints don't count). */
function segmentsProperlyCross(a: LatLng, b: LatLng, c: LatLng, d: LatLng): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/**
 * Whether the outline crosses or touches itself anywhere other than at the
 * shared vertex of two neighbouring edges ("The zone outline crosses itself").
 */
export function ringSelfIntersects(ring: LatLngRing): boolean {
  const n = ring.length;
  if (n < 4) {
    // A triangle can only be degenerate (collinear).
    return n === 3 && orient(ring[0], ring[1], ring[2]) === 0;
  }
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      // Skip the same and neighbouring edges.
      if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
      if (segmentsIntersect(a, b, ring[j], ring[(j + 1) % n])) return true;
    }
  }
  return false;
}

/** Shoelace area in degrees² (sign is orientation). */
export function ringArea(ring: LatLngRing): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += (ring[j][1] + ring[i][1]) * (ring[j][0] - ring[i][0]);
  }
  return s / 2;
}

/**
 * Whether two simple outlines share any area (D12: touching edges or a
 * shared vertex don't count). Edges crossing, or a vertex of one strictly
 * inside the other, or identical outlines.
 */
export function ringsOverlap(a: LatLngRing, b: LatLngRing): boolean {
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (segmentsProperlyCross(p, q, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  const strictlyInside = (pt: LatLng, ring: LatLngRing) => {
    if (!pointInRing(pt, ring)) return false;
    for (let i = 0; i < ring.length; i++) {
      const s = ring[i];
      const e = ring[(i + 1) % ring.length];
      if (orient(s, e, pt) === 0 && onSegment(s, e, pt)) return false;
    }
    return true;
  };
  if (a.some((p) => strictlyInside(p, b)) || b.some((p) => strictlyInside(p, a))) return true;
  // Edge midpoints catch outlines whose vertices all sit on the other's edges.
  const mid = (r: LatLngRing, i: number): LatLng => {
    const s = r[i];
    const e = r[(i + 1) % r.length];
    return [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2];
  };
  for (let i = 0; i < a.length; i++) if (strictlyInside(mid(a, i), b)) return true;
  for (let i = 0; i < b.length; i++) if (strictlyInside(mid(b, i), a)) return true;
  // Same outline (every vertex on the other's boundary): overlap unless degenerate.
  const centroid = (r: LatLngRing): LatLng => {
    let la = 0;
    let ln = 0;
    for (const p of r) {
      la += p[0];
      ln += p[1];
    }
    return [la / r.length, ln / r.length];
  };
  return strictlyInside(centroid(a), b) && strictlyInside(centroid(b), a);
}

export type RingProblem = 'too_few' | 'too_many' | 'self_intersects' | 'invalid';

/** The first problem with an outline, after `normalizeRing`, or null. */
export function ringProblem(ring: LatLngRing): RingProblem | null {
  if (!ring.every(isLatLng)) return 'invalid';
  if (ring.length < DELIVERY_LIMITS.zoneVerticesMin) return 'too_few';
  if (ring.length > DELIVERY_LIMITS.zoneVerticesMax) return 'too_many';
  if (ringSelfIntersects(ring)) return 'self_intersects';
  return null;
}

export const RING_PROBLEM_MESSAGES: Readonly<Record<RingProblem, string>> = {
  too_few: 'A zone needs at least 3 points.',
  too_many: `A zone can have at most ${DELIVERY_LIMITS.zoneVerticesMax} points.`,
  self_intersects: 'The zone outline crosses itself.',
  invalid: 'Every point needs a latitude (−90 to 90) and a longitude (−180 to 180).',
};
