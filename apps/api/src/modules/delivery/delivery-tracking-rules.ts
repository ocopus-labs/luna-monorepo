import * as crypto from 'crypto';
import {
  DELIVERY_TRACKING_TTL_DAYS,
  RIDER_LOCATION_FRESH_MS,
  isTerminalDeliveryStatus,
} from '@ocopus/domain';

/**
 * Pure delivery tracking rules (CX5): link expiry, the guest's view of the
 * rider's point and the rider token hash. No Nest or Prisma imports, so the
 * order tracker and specs can use them without loading the module.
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

/**
 * The rider's shared point, for a guest: only while the delivery is on the
 * way and the point is fresh (plan §12.2). Never after the end (the columns
 * are cleared then anyway).
 */
export function guestRiderLocation(
  d: {
    status: string;
    riderLat?: number | null;
    riderLng?: number | null;
    riderLocatedAt?: Date | null;
  },
  now: Date,
): { lat: number; lng: number; at: string } | null {
  if (d.status !== 'in_transit') return null;
  if (d.riderLat == null || d.riderLng == null || !d.riderLocatedAt) {
    return null;
  }
  if (now.getTime() - d.riderLocatedAt.getTime() > RIDER_LOCATION_FRESH_MS) {
    return null;
  }
  return {
    lat: d.riderLat,
    lng: d.riderLng,
    at: d.riderLocatedAt.toISOString(),
  };
}
