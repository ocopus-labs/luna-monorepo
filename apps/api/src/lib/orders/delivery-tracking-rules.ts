import * as crypto from 'crypto';
import {
  DELIVERY_TRACKING_TTL_DAYS,
  RIDER_LOCATION_FRESH_MS,
  guestRiderView,
  isTerminalDeliveryStatus,
} from '@ocopus/domain';

/**
 * Pure delivery tracking rules (CX5): link expiry, the guest's view of the
 * rider's point and the rider token hash. No Nest or Prisma imports, so the
 * order tracker and specs can use them without loading the module.
 *
 * Shared (BND-3b): the guest order tracker (commerce `CustomerOrderService`)
 * reads them over the order's `Delivery` row without the delivery pack, which
 * re-exports them from `delivery-tracking-rules.ts`.
 */

const DAY_MS = 86_400_000;

/** SHA-256 hex of a rider link token: only the hash is stored. */
export function hashRiderToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * When a delivery's public tracking link stops answering (BE-DLV-08): the
 * TTL after it ended. Older rows without `endedAt` fall back to the delivery
 * time, then the last change. Null while it is under way.
 */
export function trackingExpiresAt(d: {
  status: string;
  endedAt?: Date | null;
  deliveredAt?: Date | null;
  updatedAt?: Date | null;
}): Date | null {
  if (!isTerminalDeliveryStatus(d.status)) return null;
  const ended = d.endedAt ?? d.deliveredAt ?? d.updatedAt ?? null;
  return ended
    ? new Date(ended.getTime() + DELIVERY_TRACKING_TTL_DAYS * DAY_MS)
    : null;
}

/** What a guest tracker may say about the rider's position (CX5, CX8). */
export interface GuestRiderPosition {
  /** Rounded to ~100 m (`RIDER_GUEST_DECIMALS`); null when not sent. */
  location: { lat: number; lng: number; at: string } | null;
  /** Within `RIDER_ARRIVING_M` of the drop pin: say "Arriving", send no point. */
  arriving: boolean;
}

/**
 * The rider's shared point, for a guest: only while the delivery is on the
 * way and the point is fresh (plan §12.2), rounded to ~100 m, and not at all
 * once the rider is within ~150 m of the drop pin (CX8: near the end a
 * precise dot would show the guest's door to anyone holding the link). Never
 * after the end (the columns are cleared then anyway). The rider's own page
 * and the staff board are unaffected.
 */
export function guestRiderPosition(
  d: {
    status: string;
    riderLat?: number | null;
    riderLng?: number | null;
    riderLocatedAt?: Date | null;
    /** The exact drop pin (server-side only). */
    latitude?: number | null;
    longitude?: number | null;
  },
  now: Date,
): GuestRiderPosition {
  const none = { location: null, arriving: false };
  if (d.status !== 'in_transit') return none;
  if (d.riderLat == null || d.riderLng == null || !d.riderLocatedAt) {
    return none;
  }
  if (now.getTime() - d.riderLocatedAt.getTime() > RIDER_LOCATION_FRESH_MS) {
    return none;
  }
  const drop =
    d.latitude != null && d.longitude != null
      ? { lat: d.latitude, lng: d.longitude }
      : null;
  const view = guestRiderView({ lat: d.riderLat, lng: d.riderLng }, drop);
  if (view.kind === 'arriving') return { location: null, arriving: true };
  if (view.kind === 'hidden') return none;
  return {
    location: {
      lat: view.lat,
      lng: view.lng,
      at: d.riderLocatedAt.toISOString(),
    },
    arriving: false,
  };
}

/** {@link guestRiderPosition}'s point alone. */
export function guestRiderLocation(
  d: Parameters<typeof guestRiderPosition>[0],
  now: Date,
): { lat: number; lng: number; at: string } | null {
  return guestRiderPosition(d, now).location;
}
